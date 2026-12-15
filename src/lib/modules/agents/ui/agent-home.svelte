<script lang="ts">
	import { resolve } from '$app/paths';
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import type { Page } from '$lib/shared/keyset-cursor';
	import { onDestroy, untrack } from 'svelte';
	import {
		ArrowLeft,
		AtSign,
		BookOpen,
		Bot,
		Brain,
		Inbox,
		MessagesSquare,
		Receipt as ReceiptIcon,
		TriangleAlert,
		Webhook
	} from '@lucide/svelte';
	import type { AgentProfile } from '../domain/agent';
	import type { ApprovalView } from '../domain/approval';
	import type { InboxEntry } from '../domain/item';
	import type { IssuedAddress } from '../domain/mail-address';
	import type { Receipt } from '../domain/receipt';
	import type { LatestMessages } from '../ports/agent-homes';
	import AgentAddresses from './agent-addresses.svelte';
	import AgentApprovals from './agent-approvals.svelte';
	import AgentChat from './agent-chat.svelte';
	import AgentHooks, { type HookEntry } from './agent-hooks.svelte';
	import AgentInbox from './agent-inbox.svelte';
	import { LiveChannel } from './live-channel.svelte';

	let {
		agent,
		profile,
		messages,
		inbox,
		hooks,
		emailDomain,
		addresses,
		trail,
		approvals,
		canManage = true,
		modelKey = Promise.resolve(null)
	}: {
		/** Who the agent is, from its home; read before the page renders (it is the ownership check). */
		agent: Pick<AgentProfile, 'agentId' | 'address' | 'name'>;
		profile: Promise<AgentProfile | null>;
		/**
		 * The latest messages and the feed's head. The chat section continues from there on the live
		 * socket, and loads earlier messages on its own.
		 */
		messages: Promise<LatestMessages>;
		/** The newest page of the inbox. The inbox section searches and pages from there on its own. */
		inbox: Promise<Page<InboxEntry>>;
		/** The newest page of the webhooks the agent has issued (stage 7). Never a secret. */
		hooks: Promise<readonly HookEntry[]>;
		/** The agent mail domain, or null when agent email is off. */
		emailDomain: string | null;
		/** The newest page of the mail addresses the agent has issued. */
		addresses: Promise<readonly IssuedAddress[]>;
		trail: Promise<readonly Receipt[]>;
		/** Actions waiting for an admin (stage 6). Every member sees them; only an admin decides. */
		approvals: Promise<readonly ApprovalView[]>;
		/**
		 * Whether this member may manage the agent's addresses and webhooks (an admin, stages 5 and 7), and
		 * grant or revoke its waiting actions (stage 6).
		 */
		canManage?: boolean;
		/**
		 * Whether the agent has a model key (models stage 1): a warning on the Models and budget link
		 * until it does. Null or pending shows nothing.
		 */
		modelKey?: Promise<{ readonly chosen: boolean } | null>;
	} = $props();

	// The page's one socket to the agent's home (agents stage 8). The chat section starts it, from
	// the head it loaded with; the approvals listen on it too. Every section's first read came from
	// one call to the home, so this upgrade is the page's only other one.
	const live = untrack(
		() => new LiveChannel({ path: resolve('/api/agents/[agent]/live', { agent: agent.agentId }) })
	);
	onDestroy(() => live.stop());

	/** The place a receipt's target names (`place:<id>` or a path under it), to link the trail to it. */
	function placeIdOf(target: string): string | null {
		return (
			/^place:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/.exec(
				target
			)?.[1] ?? null
		);
	}
</script>

<div class="space-y-8">
	<div class="space-y-3">
		<a
			href={resolve('/app/agents')}
			class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
		>
			<ArrowLeft class="size-4" aria-hidden="true" /> Agents
		</a>
		<div class="flex items-center gap-3">
			<div class="rounded-lg bg-primary/10 p-2 text-primary">
				<Bot class="size-6" aria-hidden="true" />
			</div>
			<div class="min-w-0">
				<h1 class="text-3xl font-semibold tracking-tight">{agent.name}</h1>
				<code class="text-sm break-all text-muted-foreground" data-testid="agent-address"
					>{agent.address}</code
				>
			</div>
			<a
				href={resolve('/app/agents/[agent]/thinking', { agent: agent.agentId })}
				class="ml-auto inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
			>
				<Brain class="size-4" aria-hidden="true" /> Models and budget
				{#await modelKey then key}
					{#if key && !key.chosen}
						<span
							class="ml-1 inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive"
							data-testid="models-link-warning"
						>
							<TriangleAlert class="size-3" aria-hidden="true" /> No key
						</span>
					{/if}
				{/await}
			</a>
			<!-- Recall R2: what the agent remembers. The label folds into the icon on a phone. -->
			<a
				href={resolve('/app/agents/[agent]/memory', { agent: agent.agentId })}
				class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
				title="Memory"
				data-testid="memory-link"
			>
				<BookOpen class="size-4" aria-hidden="true" /><span class="sr-only sm:not-sr-only"
					>Memory</span
				>
			</a>
		</div>
	</div>

	<Card>
		<CardHeader>
			<CardTitle class="text-base">Home</CardTitle>
			<CardDescription>What the agent's own home records about itself.</CardDescription>
		</CardHeader>
		<CardContent>
			{#await profile}
				<div class="h-16 animate-pulse rounded-lg bg-muted/40" aria-label="Loading home"></div>
			{:then home}
				{#if home}
					<dl class="grid gap-3 text-sm sm:grid-cols-[10rem_1fr]">
						<dt class="text-muted-foreground">Purpose</dt>
						<dd>{home.purpose}</dd>
						<dt class="text-muted-foreground">Constitution</dt>
						<dd>version {home.version}</dd>
						<dt class="text-muted-foreground">Born</dt>
						<dd>{home.bornAt.toLocaleString()}</dd>
					</dl>
				{:else}
					<p role="alert" class="text-sm text-destructive">
						The directory lists this agent, but its home is empty.
					</p>
				{/if}
			{:catch}
				<p role="alert" class="text-sm text-destructive">The agent's home could not be reached.</p>
			{/await}
		</CardContent>
	</Card>

	<section aria-labelledby="chat-heading" class="space-y-3">
		<h2 id="chat-heading" class="flex items-center gap-2 text-lg font-semibold">
			<MessagesSquare class="size-5" aria-hidden="true" /> Chat
		</h2>
		{#await messages}
			<div class="h-40 animate-pulse rounded-lg border bg-muted/40" aria-label="Loading chat"></div>
		{:then first}
			<AgentChat agentId={agent.agentId} agent={agent.address} {first} {live} />
		{:catch}
			<p role="alert" class="text-sm text-destructive">The conversation could not be read.</p>
		{/await}
	</section>

	<section aria-labelledby="inbox-heading" class="space-y-3">
		<h2 id="inbox-heading" class="flex items-center gap-2 text-lg font-semibold">
			<Inbox class="size-5" aria-hidden="true" /> Inbox
		</h2>
		<p class="text-sm text-muted-foreground">
			Everything that reached {agent.address}, on every channel, stored once and searchable.
		</p>
		{#await inbox}
			<div
				class="h-40 animate-pulse rounded-lg border bg-muted/40"
				aria-label="Loading inbox"
			></div>
		{:then first}
			<AgentInbox agentId={agent.agentId} {first} />
		{:catch}
			<p role="alert" class="text-sm text-destructive">The inbox could not be read.</p>
		{/await}
	</section>

	<section aria-labelledby="addresses-heading" class="space-y-3">
		<h2 id="addresses-heading" class="flex items-center gap-2 text-lg font-semibold">
			<AtSign class="size-5" aria-hidden="true" /> Addresses
		</h2>
		<Card>
			<CardContent>
				{#await addresses}
					<div
						class="h-16 animate-pulse rounded-lg bg-muted/40"
						aria-label="Loading addresses"
					></div>
				{:then issued}
					<AgentAddresses {emailDomain} addresses={issued} {canManage} />
				{:catch}
					<p role="alert" class="text-sm text-destructive">The addresses could not be read.</p>
				{/await}
			</CardContent>
		</Card>
	</section>

	<section aria-labelledby="hooks-heading" class="space-y-3">
		<h2 id="hooks-heading" class="flex items-center gap-2 text-lg font-semibold">
			<Webhook class="size-5" aria-hidden="true" /> Webhooks
		</h2>
		<Card>
			<CardContent>
				{#await hooks}
					<div
						class="h-16 animate-pulse rounded-lg bg-muted/40"
						aria-label="Loading webhooks"
					></div>
				{:then issued}
					<AgentHooks agentId={agent.agentId} hooks={issued} {canManage} />
				{:catch}
					<p role="alert" class="text-sm text-destructive">The webhooks could not be read.</p>
				{/await}
			</CardContent>
		</Card>
	</section>

	<section aria-labelledby="trail-heading" class="space-y-3">
		<h2 id="trail-heading" class="flex items-center gap-2 text-lg font-semibold">
			<ReceiptIcon class="size-5" aria-hidden="true" /> Trail
		</h2>
		{#await approvals}
			<div
				class="h-12 animate-pulse rounded-lg border bg-muted/40"
				aria-label="Loading approvals"
			></div>
		{:then waiting}
			<AgentApprovals
				agentId={agent.agentId}
				approvals={waiting}
				{hooks}
				{live}
				canDecide={canManage}
			/>
		{:catch}
			<p role="alert" class="text-sm text-destructive">The approvals could not be read.</p>
		{/await}
		{#await trail}
			<div
				class="h-24 animate-pulse rounded-lg border bg-muted/40"
				aria-label="Loading trail"
			></div>
		{:then receipts}
			<ol class="divide-y rounded-lg border" aria-label="Receipts">
				{#each receipts as receipt (receipt.id)}
					<li class="grid min-w-0 grid-cols-1 gap-1 p-4 text-sm" data-testid="receipt">
						<div class="flex flex-wrap items-baseline gap-x-3">
							<span class="font-medium" data-testid="receipt-verb">{receipt.verb}</span>
							{#if placeIdOf(receipt.target)}
								<a
									class="underline-offset-4 hover:underline"
									href={resolve('/app/places/[place]', { place: placeIdOf(receipt.target)! })}
									><code class="break-all" data-testid="receipt-target">{receipt.target}</code></a
								>
							{:else}
								<code class="break-all" data-testid="receipt-target">{receipt.target}</code>
							{/if}
							<span class="text-xs text-muted-foreground"
								>{receipt.occurredAt.toLocaleString()}</span
							>
						</div>
						<div class="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
							<span class="break-all">actor <code>{receipt.actor}</code></span>
							<span>result {receipt.result}</span>
							<span data-testid="receipt-witness">witness {receipt.witness}</span>
							{#if receipt.actionId}
								<span data-testid="receipt-action">action <code>{receipt.actionId}</code></span>
							{/if}
							<span>cause {receipt.causeId ?? 'none'}</span>
							<span>depth {receipt.depth}</span>
						</div>
						<code class="truncate text-xs text-muted-foreground">{receipt.contentHash}</code>
					</li>
				{:else}
					<li class="p-4 text-sm text-muted-foreground">No receipts yet.</li>
				{/each}
			</ol>
		{:catch}
			<p role="alert" class="text-sm text-destructive">The trail could not be read.</p>
		{/await}
	</section>
</div>
