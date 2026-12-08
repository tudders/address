<script lang="ts">
	import { resolve } from '$app/paths';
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
	import { Bot, Inbox } from '@lucide/svelte';
	import { handleRules, type AgentListing } from '../domain/agent';

	let {
		agents,
		message = null,
		messageFailed = false
	}: {
		/** Unawaited: the list is its own section and renders its own pending state. */
		agents: Promise<readonly AgentListing[]>;
		message?: string | null;
		messageFailed?: boolean;
	} = $props();
</script>

<div class="space-y-8">
	<div>
		<h1 class="text-3xl font-semibold tracking-tight">Agents</h1>
		<p class="mt-2 max-w-3xl text-muted-foreground">
			Each agent has a permanent address and a private home. Everything that happens to it is
			recorded there as a receipt.
		</p>
	</div>

	<Card>
		<CardHeader>
			<CardTitle class="text-base">Birth an agent</CardTitle>
			<CardDescription>The handle becomes its address and can never change.</CardDescription>
		</CardHeader>
		<CardContent>
			<SubmitForm action="?/birth" class="grid gap-4">
				<div class="grid gap-4 sm:grid-cols-2">
					<div class="grid gap-1.5">
						<Label for="agent-handle">Handle</Label>
						<Input
							id="agent-handle"
							name="handle"
							required
							autocomplete="off"
							spellcheck="false"
							maxlength={handleRules.max}
							placeholder="scout"
							aria-describedby="agent-handle-rule"
						/>
						<p id="agent-handle-rule" class="text-xs text-muted-foreground">
							{handleRules.description}
						</p>
					</div>
					<div class="grid gap-1.5">
						<Label for="agent-name">Name</Label>
						<Input
							id="agent-name"
							name="name"
							required
							maxlength={handleRules.nameMax}
							placeholder="Scout"
						/>
					</div>
				</div>
				<div class="grid gap-1.5">
					<Label for="agent-purpose">Purpose</Label>
					<textarea
						id="agent-purpose"
						name="purpose"
						required
						rows="3"
						maxlength={handleRules.purposeMax}
						placeholder="Find gardening forums worth joining"
						class="w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm"
					></textarea>
				</div>
				<div class="flex flex-wrap items-center gap-3">
					<SubmitButton>Birth agent</SubmitButton>
					{#if message}
						<p
							role={messageFailed ? 'alert' : 'status'}
							class="text-sm {messageFailed ? 'text-destructive' : 'text-muted-foreground'}"
						>
							{message}
						</p>
					{/if}
				</div>
			</SubmitForm>
		</CardContent>
	</Card>

	<section aria-labelledby="agents-heading" class="space-y-3">
		<h2 id="agents-heading" class="text-lg font-semibold">Your agents</h2>
		{#await agents}
			<div
				class="h-24 animate-pulse rounded-lg border bg-muted/40"
				aria-label="Loading agents"
			></div>
		{:then list}
			{#if list.length === 0}
				<div
					class="flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground"
				>
					<Inbox class="size-6" aria-hidden="true" />
					<p>No agents yet. Birth one above.</p>
				</div>
			{:else}
				<ul class="divide-y rounded-lg border">
					{#each list as agent (agent.agentId)}
						<li>
							<a
								href={resolve('/app/agents/[handle]', { handle: agent.handle })}
								class="flex items-start gap-3 p-4 transition-colors hover:bg-muted/40"
							>
								<div class="rounded-lg bg-primary/10 p-2 text-primary">
									<Bot class="size-5" aria-hidden="true" />
								</div>
								<div class="min-w-0 space-y-1">
									<div class="flex flex-wrap items-baseline gap-x-3">
										<span class="font-medium">{agent.name}</span>
										<code class="text-xs text-muted-foreground">{agent.address}</code>
									</div>
									<p class="text-sm text-muted-foreground">{agent.purpose}</p>
								</div>
							</a>
						</li>
					{/each}
				</ul>
			{/if}
		{:catch}
			<p role="alert" class="text-sm text-destructive">The directory could not be read.</p>
		{/await}
	</section>
</div>
