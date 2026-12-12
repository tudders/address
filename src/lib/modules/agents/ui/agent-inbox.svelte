<!--
	The agent's unified inbox: everything that arrived, on every channel, newest first. It owns its
	data after the first page: search, filters, paging, and the item view all read the same API the
	Expo app does (`GET /api/agents/<id>/inbox`, `…/inbox/<item id>`), so nothing here reloads the page.
	Picking an author or a thread in an item's graph filters the inbox to it: "everything from X",
	"the thread this came from".
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import type { Page } from '$lib/shared/keyset-cursor';
	import { untrack } from 'svelte';
	import type { AgentId } from '../domain/agent';
	import { inboxRules, type Edge, type Entity, type InboxEntry, type Item } from '../domain/item';
	import type { Receipt } from '../domain/receipt';

	let { agentId, first }: { agentId: AgentId; first: Page<InboxEntry> } = $props();

	type Wire<T> = Omit<T, 'receivedAt'> & { receivedAt: string };
	interface View {
		item: Item;
		edges: Edge[];
		entities: Entity[];
		thread: InboxEntry[];
		causedBy: InboxEntry | null;
		replies: InboxEntry[];
		caused: { items: InboxEntry[]; receipts: Receipt[] };
	}

	const seed = untrack(() => first);
	let entries = $state<InboxEntry[]>([...seed.items]);
	let next = $state<string | null>(seed.next);
	let q = $state('');
	let filters = $state<{ channel: string; author: string; locale: string }>({
		channel: '',
		author: '',
		locale: ''
	});
	let loading = $state(false);
	let problem = $state<string | null>(null);
	let view = $state<View | null>(null);
	let viewing = $state<string | null>(null);

	const channels = ['', 'chat', 'email', 'webhook', 'voice'] as const;
	const filtered = $derived(Boolean(q.trim() || filters.author || filters.locale));

	const entry = (wire: Wire<InboxEntry>): InboxEntry => ({
		...wire,
		receivedAt: new Date(wire.receivedAt)
	});

	async function read<T>(path: string): Promise<T | null> {
		const response = await fetch(path, { headers: { accept: 'application/json' } });
		if (!response.ok) {
			const body = (await response.json().catch(() => null)) as {
				error?: { message?: string };
			} | null;
			problem = body?.error?.message ?? 'The inbox could not be read. Try again.';
			return null;
		}
		problem = null;
		return (await response.json()) as T;
	}

	async function load(more = false) {
		loading = true;
		try {
			const query = { limit: '25', q: q.trim(), ...filters, before: more ? (next ?? '') : '' };
			const params = new URLSearchParams(Object.entries(query).filter(([, value]) => value));
			const page = await read<{ items: Wire<InboxEntry>[]; next: string | null }>(
				`${resolve('/api/agents/[agent]/inbox', { agent: agentId })}?${params}`
			);
			if (!page) return;
			const items = page.items.map(entry);
			entries = more ? [...entries, ...items] : items;
			next = page.next;
		} finally {
			loading = false;
		}
	}

	async function open(id: string) {
		viewing = id;
		const wire = await read<View>(
			resolve('/api/agents/[agent]/inbox/[id]', { agent: agentId, id })
		);
		if (!wire || viewing !== id) return;
		view = {
			...wire,
			item: { ...wire.item, receivedAt: new Date(wire.item.receivedAt) },
			thread: wire.thread.map((item) => entry(item as unknown as Wire<InboxEntry>)),
			replies: wire.replies.map((item) => entry(item as unknown as Wire<InboxEntry>)),
			causedBy: wire.causedBy ? entry(wire.causedBy as unknown as Wire<InboxEntry>) : null,
			caused: {
				items: wire.caused.items.map((item) => entry(item as unknown as Wire<InboxEntry>)),
				receipts: wire.caused.receipts
			}
		};
	}

	function filterBy(key: 'author' | 'locale', value: string) {
		filters = { channel: '', author: '', locale: '', [key]: value };
		q = '';
		view = null;
		viewing = null;
		void load();
	}

	function clear() {
		filters = { channel: '', author: '', locale: '' };
		q = '';
		void load();
	}

	function search(event: SubmitEvent) {
		event.preventDefault();
		void load();
	}

	const labelOf = (key: string) =>
		view?.entities.find((entity) => entity.key === key)?.label ?? null;
	const outgoing = $derived(
		view?.edges.filter(
			(edge) => edge.itemId === view?.item.id && !['from', 'in-locale'].includes(edge.kind)
		) ?? []
	);
</script>

{#snippet badges(item: Pick<InboxEntry, 'channel' | 'trust'>)}
	<Badge variant="secondary" data-testid="inbox-channel">{item.channel}</Badge>
	{#if item.trust === 'instruction'}
		<Badge variant="outline" data-testid="inbox-trust">instruction</Badge>
	{/if}
{/snippet}

{#snippet row(item: InboxEntry, compact = false)}
	<button
		type="button"
		class="grid w-full gap-1 p-3 text-left text-sm hover:bg-muted/50 {viewing === item.id
			? 'bg-muted/60'
			: ''}"
		onclick={() => open(item.id)}
		data-testid="inbox-entry"
	>
		<span class="flex flex-wrap items-center gap-2">
			{@render badges(item)}
			<code class="truncate text-xs">{item.author}</code>
			<time class="ml-auto text-xs text-muted-foreground" datetime={item.receivedAt.toISOString()}
				>{item.receivedAt.toLocaleString()}</time
			>
		</span>
		{#if item.subject}<span class="font-medium">{item.subject}</span>{/if}
		{#if !compact}
			<span class="line-clamp-2 text-muted-foreground" data-testid="inbox-preview">
				{#if item.snippet}
					{#each item.snippet as part, index (index)}{#if part.hit}<mark
								class="rounded bg-primary/15 px-0.5 text-foreground">{part.text}</mark
							>{:else}{part.text}{/if}{/each}
				{:else}
					{item.preview}
				{/if}
			</span>
		{/if}
	</button>
{/snippet}

<div class="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
	<div class="space-y-3">
		<form role="search" class="flex flex-wrap items-end gap-2" onsubmit={search}>
			<div class="grid min-w-48 flex-1 gap-1">
				<Label for="inbox-q" class="sr-only">Search the inbox</Label>
				<Input
					id="inbox-q"
					name="q"
					type="search"
					maxlength={inboxRules.queryMax}
					placeholder="Search every channel"
					bind:value={q}
				/>
			</div>
			<Label for="inbox-channel" class="sr-only">Channel</Label>
			<select
				id="inbox-channel"
				class="h-9 rounded-md border border-input bg-transparent px-2 text-sm"
				bind:value={filters.channel}
				onchange={() => load()}
			>
				{#each channels as channel (channel)}
					<option value={channel}>{channel || 'All channels'}</option>
				{/each}
			</select>
			<Button type="submit" {loading}>Search</Button>
		</form>

		{#if filters.author || filters.locale}
			<p class="flex flex-wrap items-center gap-2 text-sm" data-testid="inbox-filter">
				{filters.author ? 'From' : 'In'}
				<code>{filters.author || filters.locale}</code>
				<Button variant="ghost" size="sm" onclick={clear}>Clear</Button>
			</p>
		{/if}
		{#if problem}<p role="alert" class="text-sm text-destructive">{problem}</p>{/if}

		<ol class="divide-y rounded-lg border" aria-label="Inbox">
			{#each entries as item (item.id)}
				<li>{@render row(item)}</li>
			{:else}
				<li class="p-4 text-sm text-muted-foreground">
					{filtered || filters.channel
						? next
							? 'Nothing matches among the newest items. Look at older ones.'
							: 'Nothing matches.'
						: 'Nothing has arrived yet.'}
				</li>
			{/each}
		</ol>
		<div class="flex gap-2">
			{#if next}
				<Button variant="outline" size="sm" {loading} onclick={() => load(true)}>Older</Button>
			{/if}
			<Button variant="ghost" size="sm" {loading} onclick={() => load()}>Refresh</Button>
		</div>
	</div>

	<aside class="rounded-lg border p-4 text-sm" aria-label="Item" data-testid="inbox-item">
		{#if !view}
			<p class="text-muted-foreground">
				Pick an item to see who sent it, its thread, and what it caused.
			</p>
		{:else}
			{@const item = view.item}
			<div class="space-y-4">
				<div class="space-y-1">
					<div class="flex flex-wrap items-center gap-2">
						{@render badges(item)}
						<time class="text-xs text-muted-foreground" datetime={item.receivedAt.toISOString()}
							>{item.receivedAt.toLocaleString()}</time
						>
					</div>
					{#if item.subject}<h3 class="font-semibold">{item.subject}</h3>{/if}
					<p class="whitespace-pre-wrap" data-testid="inbox-body">{item.body}</p>
					{#if item.attachments.length > 0}
						<ul class="text-xs text-muted-foreground">
							{#each item.attachments as file (file.key)}
								<li>{file.name ?? file.type} · {file.size} bytes</li>
							{/each}
						</ul>
					{/if}
				</div>

				<dl class="grid gap-2 sm:grid-cols-[6rem_1fr]">
					<dt class="text-muted-foreground">From</dt>
					<dd>
						<button
							type="button"
							class="text-left underline-offset-2 hover:underline"
							data-testid="edge-from"
							onclick={() => filterBy('author', item.author)}
						>
							{labelOf(item.author) ?? ''} <code>{item.author}</code>
						</button>
					</dd>
					<dt class="text-muted-foreground">Thread</dt>
					<dd>
						<button
							type="button"
							class="text-left underline-offset-2 hover:underline"
							data-testid="edge-locale"
							onclick={() => filterBy('locale', item.locale)}
						>
							<code>{item.locale}</code> · {view.thread.length} item{view.thread.length === 1
								? ''
								: 's'}
						</button>
					</dd>
					{#each outgoing as edge (`${edge.kind} ${edge.to}`)}
						<dt class="text-muted-foreground">{edge.kind}</dt>
						<dd data-testid="edge">
							{labelOf(edge.to) ?? ''} <code>{edge.to}</code>
						</dd>
					{/each}
				</dl>

				{#if view.causedBy}
					<section class="space-y-1">
						<h4 class="text-xs font-medium text-muted-foreground uppercase">Answers</h4>
						<div class="rounded border">{@render row(view.causedBy, true)}</div>
					</section>
				{/if}
				{#if view.replies.length > 0}
					<section class="space-y-1">
						<h4 class="text-xs font-medium text-muted-foreground uppercase">Replies</h4>
						<ol class="divide-y rounded border">
							{#each view.replies as reply (reply.id)}<li>{@render row(reply, true)}</li>{/each}
						</ol>
					</section>
				{/if}
				<section class="space-y-1" data-testid="inbox-caused">
					<h4 class="text-xs font-medium text-muted-foreground uppercase">What it caused</h4>
					{#if view.caused.receipts.length === 0 && view.caused.items.length === 0}
						<p class="text-muted-foreground">Nothing yet.</p>
					{:else}
						<ol class="divide-y rounded border">
							{#each view.caused.items as caused (caused.id)}<li>
									{@render row(caused, true)}
								</li>{/each}
							{#each view.caused.receipts as receipt (receipt.id)}
								<li class="p-3 text-xs">
									<span class="font-medium">{receipt.verb}</span>
									<code>{receipt.target}</code> by <code>{receipt.actor}</code>
								</li>
							{/each}
						</ol>
					{/if}
				</section>
				{#if view.thread.length > 1}
					<section class="space-y-1">
						<h4 class="text-xs font-medium text-muted-foreground uppercase">Thread</h4>
						<ol class="divide-y rounded border">
							{#each view.thread as other (other.id)}<li>{@render row(other, true)}</li>{/each}
						</ol>
					</section>
				{/if}
			</div>
		{/if}
	</aside>
</div>
