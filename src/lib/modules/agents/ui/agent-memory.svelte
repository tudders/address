<!--
	What the agent remembers, and what its owner decides it may remember (recall R2, decision 9). A
	section that owns its data (ADR 0003): it paints a skeleton until the home answers. Every member
	sees the four settings, how far remembering has got, and the history's progress and cost; only an
	admin (`agent: manage`) gets the switches. Each switch is its own enhanced form, and the page shows
	the answer the change returned rather than reading the home again.
-->
<script lang="ts" module>
	import type { RecallStatus } from '../domain/recall';

	/** `GET /api/agents/<id>/recall` (docs/neon/expo-client.md, "Memory"). */
	export type RecallView = RecallStatus & { readonly historyEstimateMicroUsd: number | null };

	export type RecallSwitchName = 'on' | 'history' | 'email' | 'webhook';
</script>

<script lang="ts">
	import { Badge } from '$lib/components/ui/badge';
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import { formatUsd } from '$lib/modules/thinking/client';
	import { Globe, History, Mail, Sparkles, Webhook } from '@lucide/svelte';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { onMount, type Component } from 'svelte';

	let {
		recall,
		latest = null,
		canChange = false,
		message = null,
		problem = null
	}: {
		/** The home's answer, streamed. */
		recall: Promise<RecallView>;
		/** The answer to the change just made, which replaces `recall` until the page is read again. */
		latest?: RecallView | null;
		/** Only an admin changes what is remembered (`agent: manage`). */
		canChange?: boolean;
		message?: string | null;
		problem?: string | null;
	} = $props();

	// Dates are in the reader's time zone once the page is live; the server's render says UTC, so the
	// two never disagree during hydration.
	let mounted = $state(false);
	onMount(() => (mounted = true));
	function when(iso: string): string {
		const at = new Date(iso);
		return mounted
			? at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
			: `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
	}

	const count = (n: number, one: string, many: string) =>
		`${n.toLocaleString('en')} ${n === 1 ? one : many}`;

	// A change answers with the new view, so the page shows it without reading the home again or
	// putting the section back behind its skeleton.
	const keepSection: SubmitFunction =
		() =>
		async ({ update }) =>
			update({ invalidateAll: false });

	interface Switch {
		readonly name: RecallSwitchName;
		readonly title: string;
		readonly icon: Component;
		readonly on: string;
		readonly off: string;
	}

	const switches: readonly Switch[] = [
		{
			name: 'on',
			title: 'Remember conversations',
			icon: Sparkles,
			on: 'The agent remembers what it is told in chat, in mail from your organisation, and by webhooks allowed to instruct it, and looks back through it when a question needs it. A reply that looked back says where each fact came from.',
			off: 'Nothing new is remembered, and the agent answers from the conversation in front of it. What it already remembers is kept, and turning this back on carries on from where it stopped.'
		},
		{
			name: 'history',
			title: 'History from before remembering began',
			icon: History,
			on: 'The agent works back through what it was told before remembering began, newest first, a little each day. It spends at most half of its daily budget on this, so replies always have the other half.',
			off: 'Only what arrived after remembering began is remembered. Turning this on costs money: the estimate is below.'
		},
		{
			name: 'email',
			title: 'Mail from others',
			icon: Mail,
			on: 'Mail from people outside your organisation is remembered from the moment this was turned on. It is remembered as something the agent was told, never as an instruction.',
			off: 'Mail from people outside your organisation is kept in the inbox but not remembered.'
		},
		{
			name: 'webhook',
			title: 'Webhooks that inform',
			icon: Webhook,
			on: 'Deliveries to webhooks that only inform the agent are remembered from the moment this was turned on, as something it was told, never as an instruction.',
			off: 'Deliveries to webhooks that only inform the agent are kept in the inbox but not remembered.'
		}
	];

	function isOn(view: RecallView, name: RecallSwitchName): boolean {
		if (name === 'on') return view.settings.on;
		if (name === 'history') return view.settings.history;
		return view.settings.content[name];
	}

	/** How much of the history is remembered, as a whole percentage. */
	function progress(view: RecallView): number {
		const { items, remaining } = view.history;
		return items === 0 ? 100 : Math.floor(((items - remaining) / items) * 100);
	}
</script>

<div class="space-y-6" data-testid="agent-memory">
	{#if message}
		<p class="rounded-lg border bg-muted/40 p-3 text-sm" role="status" data-testid="memory-message">
			{message}
		</p>
	{/if}
	{#if problem}
		<p
			class="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
			role="alert"
			data-testid="memory-problem"
		>
			{problem}
		</p>
	{/if}

	{#await recall}
		<div class="space-y-4" aria-label="Loading memory" aria-busy="true">
			<div class="h-40 animate-pulse rounded-lg bg-muted/40"></div>
			<div class="h-28 animate-pulse rounded-lg bg-muted/40"></div>
		</div>
	{:then initial}
		{@const view = latest ?? initial}
		<Card>
			<CardHeader>
				<CardTitle class="text-base">What it remembers</CardTitle>
				<CardDescription>
					{#if canChange}
						Each setting changes what the agent remembers from now on. Nothing it already remembers
						is forgotten.
					{:else}
						Only an organisation admin can change these.
					{/if}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<ul class="divide-y rounded-lg border" aria-label="Memory settings">
					{#each switches as item (item.name)}
						{@const on = isOn(view, item.name)}
						{@const paused = item.name !== 'on' && !view.settings.on}
						<li
							class="grid gap-2 p-3 sm:grid-cols-[1fr_auto] sm:items-start sm:gap-4"
							data-testid="memory-setting"
							data-setting={item.name}
						>
							<div class="min-w-0 space-y-1">
								<div class="flex flex-wrap items-center gap-2">
									<item.icon class="size-4 text-muted-foreground" aria-hidden="true" />
									<span class="font-medium">{item.title}</span>
									<Badge variant={on ? 'default' : 'secondary'} data-testid="memory-setting-state"
										>{on ? 'On' : 'Off'}</Badge
									>
								</div>
								<p class="text-sm text-muted-foreground">{on ? item.on : item.off}</p>
								{#if paused && on}
									<p class="text-xs text-muted-foreground">
										Waits until remembering conversations is turned back on.
									</p>
								{/if}
							</div>
							{#if canChange}
								<SubmitForm action="?/change" submit={keepSection} class="sm:pt-0.5">
									<input type="hidden" name="setting" value={item.name} />
									<input type="hidden" name="value" value={on ? 'false' : 'true'} />
									<SubmitButton
										variant={on ? 'outline' : 'default'}
										size="sm"
										class="w-full sm:w-auto"
										aria-label="{on ? 'Turn off' : 'Turn on'}: {item.title}"
										>{on ? 'Turn off' : 'Turn on'}</SubmitButton
									>
								</SubmitForm>
							{/if}
						</li>
					{/each}
				</ul>
				{#if view.updatedAt}
					<p class="mt-3 text-xs text-muted-foreground" data-testid="memory-updated">
						Last changed {when(view.updatedAt)}.
					</p>
				{/if}
			</CardContent>
		</Card>

		<Card>
			<CardHeader>
				<CardTitle class="text-base">How far it has got</CardTitle>
				<CardDescription>
					Remembering happens shortly after something arrives, never while it arrives, so the newest
					messages can take a few minutes.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<dl class="grid gap-3 text-sm sm:grid-cols-[14rem_1fr]">
					<dt class="text-muted-foreground">Remembered up to</dt>
					<dd data-testid="memory-through">
						{view.remembered.through ? when(view.remembered.through) : 'Nothing remembered yet'}
					</dd>
					<dt class="text-muted-foreground">Waiting to be remembered</dt>
					<dd data-testid="memory-waiting">
						{view.remembered.waiting === 0
							? 'Nothing: it is up to date'
							: count(view.remembered.waiting, 'item', 'items')}
					</dd>
					<dt class="text-muted-foreground">History from before</dt>
					<dd class="space-y-2" data-testid="memory-history">
						{#if view.history.items === 0}
							<p>There was nothing before remembering began.</p>
						{:else}
							<p>
								{count(view.history.items - view.history.remaining, 'item', 'items')} of
								{count(view.history.items, 'item', 'items')} remembered ({progress(view)}%).
							</p>
							<div
								class="h-2 overflow-hidden rounded-full bg-muted"
								role="progressbar"
								aria-label="History remembered"
								aria-valuemin={0}
								aria-valuemax={100}
								aria-valuenow={progress(view)}
							>
								<div class="h-full bg-primary" style:width="{progress(view)}%"></div>
							</div>
							{#if view.history.remaining > 0}
								<p class="text-muted-foreground" data-testid="memory-estimate">
									{#if view.historyEstimateMicroUsd === null}
										The cost of the rest can't be estimated yet: it needs the agent's model key and
										the price of the model it remembers with.
									{:else}
										The rest costs about {formatUsd(view.historyEstimateMicroUsd)} on its current model,
										at most half of its daily budget a day.
									{/if}
								</p>
							{/if}
							{#if view.history.pausedUntil && view.settings.history}
								<p class="text-muted-foreground" data-testid="memory-paused">
									Paused until {when(view.history.pausedUntil)}: history has spent its half of the
									day's budget.
								</p>
							{/if}
						{/if}
					</dd>
				</dl>
			</CardContent>
		</Card>
	{:catch}
		<p class="rounded-lg border p-3 text-sm text-muted-foreground" role="alert">
			What the agent remembers can't be read just now. Reload the section by opening the page again.
		</p>
	{/await}

	<Card>
		<CardHeader>
			<CardTitle class="flex items-center gap-2 text-base">
				<Globe class="size-4 text-muted-foreground" aria-hidden="true" /> Web search
			</CardTitle>
		</CardHeader>
		<CardContent class="space-y-2 text-sm text-muted-foreground" data-testid="memory-web-search">
			<p>
				The agent can always search the web when a question needs it; there is no setting for this.
				A reply that used the web lists its sources, and searches are paid for from its daily
				budget.
			</p>
			<p>
				What it finds on the web is not remembered and never counts as an instruction: anything a
				turn that searched proposes to do waits for an admin's approval.
			</p>
		</CardContent>
	</Card>
</div>
