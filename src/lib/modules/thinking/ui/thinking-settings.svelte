<script lang="ts">
	import { resolve } from '$app/paths';
	import { Badge } from '$lib/components/ui/badge';
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { KeyRound, RefreshCw, Sparkles, TriangleAlert } from '@lucide/svelte';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { microUsdPerUsd } from '../domain/money';
	import type { ModelId, ModelProfile } from '../domain/model';
	import type { TaskKind } from '../domain/task';
	import { moment } from './model-format';
	import RouteEditor from './route-editor.svelte';

	/** What the page needs of the settings view; the server's `SettingsView` satisfies it. */
	interface SettingsSection {
		readonly settings: {
			readonly version: number;
			readonly dailyBudgetMicroUsd: number;
			readonly key: { readonly connectionId: string; readonly label: string } | null;
			readonly routes: readonly { readonly task: TaskKind; readonly models: readonly ModelId[] }[];
		};
		/** The organisation's keys this agent can think on. */
		readonly keys: readonly { readonly connectionId: string; readonly label: string }[];
		readonly routes: readonly {
			readonly task: TaskKind;
			readonly label: string;
			readonly description: string;
			readonly models: readonly ModelId[];
			/** The route the app proposes from the list. */
			readonly default: readonly ModelId[];
			readonly overridden: boolean;
		}[];
		/** The key's model list, or null with no key or when it can't be read and nothing is kept. */
		readonly list: {
			readonly provider: string;
			readonly listedAt: Date | string;
			readonly stale: boolean;
			readonly models: readonly ModelProfile[];
		} | null;
		readonly keyConnected: boolean;
		readonly rehearsal: boolean;
	}

	let {
		view,
		canChange,
		message = null,
		problem = null,
		thought = null
	}: {
		/** Unawaited: the section streams behind its own skeleton. */
		view: Promise<SettingsSection>;
		canChange: boolean;
		message?: string | null;
		problem?: string | null;
		thought?: { text: string; model: string; cost: string } | null;
	} = $props();

	const nameOf = (current: SettingsSection, id: ModelId) =>
		current.list?.models.find((model) => model.id === id)?.name ?? id;
	const storedRoute = (current: SettingsSection, task: TaskKind) =>
		current.settings.routes.find((route) => route.task === task)?.models ?? null;

	// With no key chosen yet and exactly one to choose, offer that one.
	const suggested = (current: SettingsSection) =>
		current.settings.key?.connectionId ??
		(current.keys.length === 1 ? current.keys[0].connectionId : '');

	// Keep the chosen values after a save, and the owner's edits after a refusal: on success the page
	// re-renders from the stored settings anyway.
	const keepValues: SubmitFunction =
		() =>
		async ({ update }) =>
			update({ reset: false });
</script>

<div class="space-y-6">
	{#if message}
		<p class="rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm" role="status">
			{message}
		</p>
	{/if}
	{#if problem}
		<p class="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm" role="alert">
			{problem}
		</p>
	{/if}

	{#await view}
		<div class="h-40 animate-pulse rounded-lg border bg-muted/40" aria-label="Loading models"></div>
	{:then current}
		<Card>
			<CardHeader>
				<div class="flex items-start gap-3">
					<div class="rounded-lg bg-primary/10 p-2 text-primary">
						<KeyRound class="size-5" aria-hidden="true" />
					</div>
					<div class="space-y-1">
						<CardTitle class="text-base">Model key</CardTitle>
						<CardDescription>
							Each agent thinks on a key you choose for it, so you pay your model provider directly.
							Nothing is spent without one.
						</CardDescription>
					</div>
				</div>
			</CardHeader>
			<CardContent>
				<p data-testid="key-status" class="text-sm">
					{#if current.settings.key}
						<span class="font-medium">{current.settings.key.label}.</span> Calls run on this key.
					{:else if current.rehearsal}
						<span class="font-medium">Rehearsal.</span> No key chosen, so answers are simulated and no
						model is called. Costs shown are what the same tokens would cost.
					{:else}
						<span class="font-medium">No key chosen.</span> This agent can't think until you choose one.
					{/if}
					{#if current.keys.length === 0}
						<a href={resolve('/app/integrations')} class="ml-1 underline underline-offset-4">
							Connect a model provider
						</a>
					{/if}
				</p>
				{#if canChange && current.keys.length > 0}
					{#key current.settings.version}
						<SubmitForm
							action="?/chooseKey"
							submit={keepValues}
							class="mt-4 flex flex-wrap items-end gap-3"
						>
							<div class="grid gap-1.5">
								<Label for="agent-key">Key for this agent</Label>
								<select
									id="agent-key"
									name="connectionId"
									class="h-9 min-w-56 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
								>
									<option value="" selected={suggested(current) === ''}>No key</option>
									{#each current.keys as key (key.connectionId)}
										<option
											value={key.connectionId}
											selected={suggested(current) === key.connectionId}
										>
											{key.label}
										</option>
									{/each}
								</select>
							</div>
							<SubmitButton variant="outline">Use this key</SubmitButton>
						</SubmitForm>
					{/key}
				{/if}
			</CardContent>
		</Card>

		<Card data-testid="models-card">
			<CardHeader>
				<div class="flex flex-wrap items-center gap-2">
					<CardTitle class="text-base">Models and budget</CardTitle>
					{#if !current.keyConnected}
						<Badge variant="default" data-testid="models-card-warning">
							<TriangleAlert aria-hidden="true" /> No model key
						</Badge>
					{/if}
				</div>
				<CardDescription>
					Choose the models each kind of thinking tries, in order, from your key's own list. If the
					first is down, or today's budget can't cover it, the next one answers instead. Until you
					choose, each task follows a default drawn from the list. A new agent thinks within $1.00 a
					day.
				</CardDescription>
			</CardHeader>
			<CardContent class="grid gap-6">
				<div
					class="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm"
					data-testid="model-list-status"
				>
					<p>
						{#if current.list}
							<span class="font-medium">{current.list.models.length} models</span>
							listed by {current.list.provider}, refreshed {moment(current.list.listedAt)}.
							{#if current.list.stale}
								<span class="text-destructive">
									The provider's list could not be read just now, so this is the last copy.
								</span>
							{/if}
						{:else if current.keyConnected}
							<span class="text-destructive">
								The model provider's list could not be read just now. Try refreshing it shortly.
							</span>
						{:else}
							Choose a model key above to pick from its provider's models.
						{/if}
					</p>
					{#if canChange && current.keyConnected}
						<SubmitForm action="?/refreshModels">
							<SubmitButton size="sm" variant="outline">
								<RefreshCw aria-hidden="true" /> Refresh the list
							</SubmitButton>
						</SubmitForm>
					{/if}
				</div>

				{#key current.settings.version}
					<SubmitForm action="?/save" submit={keepValues} class="grid gap-6">
						<fieldset disabled={!canChange} class="grid gap-6">
							<legend class="sr-only">Models for each task</legend>
							{#each current.routes as route (route.task)}
								{#if current.list}
									<RouteEditor
										task={route.task}
										label={route.label}
										description={route.description}
										defaults={route.default}
										stored={route.overridden ? storedRoute(current, route.task) : null}
										models={current.list.models}
										{canChange}
									/>
								{:else}
									<!-- No list to choose from: the route is shown, and a save leaves it as it is. -->
									<div class="grid gap-1 sm:grid-cols-[14rem_1fr] sm:gap-4" data-route={route.task}>
										<div>
											<p class="text-sm font-medium">{route.label}</p>
											<p class="text-xs text-muted-foreground">{route.description}</p>
										</div>
										<p class="text-sm text-muted-foreground">
											{route.models.length > 0
												? route.models.map((id) => nameOf(current, id)).join(', then ')
												: 'No models yet.'}
											{route.overridden ? 'Chosen here.' : ''}
										</p>
									</div>
								{/if}
							{/each}

							<div class="grid gap-1.5 sm:grid-cols-[14rem_1fr] sm:items-start sm:gap-4">
								<div>
									<Label for="daily-budget">Daily budget (USD)</Label>
									<p class="text-xs text-muted-foreground">
										This agent stops thinking for the day once this is spent; 0 pauses it. Resets at
										midnight UTC.
									</p>
								</div>
								<Input
									id="daily-budget"
									name="dailyBudgetUsd"
									inputmode="decimal"
									required
									class="max-w-40"
									value={(current.settings.dailyBudgetMicroUsd / microUsdPerUsd).toString()}
								/>
							</div>
						</fieldset>
						{#if canChange}
							<div><SubmitButton>Save</SubmitButton></div>
						{:else}
							<p class="text-sm text-muted-foreground">
								Only an organisation admin can change models or the budget.
							</p>
						{/if}
					</SubmitForm>
				{/key}
			</CardContent>
		</Card>

		{#if canChange}
			<Card>
				<CardHeader>
					<div class="flex items-start gap-3">
						<div class="rounded-lg bg-primary/10 p-2 text-primary">
							<Sparkles class="size-5" aria-hidden="true" />
						</div>
						<div class="space-y-1">
							<CardTitle class="text-base">Try it</CardTitle>
							<CardDescription>
								Send one short test thought through this agent's classify route. It is checked
								against its budget and recorded below like any other.
							</CardDescription>
						</div>
					</div>
				</CardHeader>
				<CardContent class="grid gap-3">
					<SubmitForm action="?/tryThought">
						<SubmitButton variant="outline">Send a test thought</SubmitButton>
					</SubmitForm>
					{#if thought}
						<div class="rounded-lg border p-3 text-sm" data-testid="test-thought">
							<p>{thought.text}</p>
							<p class="mt-1 text-xs text-muted-foreground">
								{nameOf(current, thought.model)} · {thought.cost}
							</p>
						</div>
					{/if}
				</CardContent>
			</Card>
		{/if}
	{:catch}
		<p role="alert" class="text-sm text-destructive">
			Model settings could not be read just now. Try again shortly.
		</p>
	{/await}
</div>
