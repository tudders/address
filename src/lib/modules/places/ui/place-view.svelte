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
	import { ArrowLeft, Braces, Inbox, MessagesSquare, Receipt as ReceiptIcon } from '@lucide/svelte';
	import { placeRules, type PlaceListing, type PlaceProfile } from '../domain/place';
	import type { PlaceReceipt } from '../domain/receipt';
	import type { Page, Thread } from '../domain/thread';
	import PostAsSelect from './post-as-select.svelte';

	let {
		listing,
		canPost,
		profile,
		threads,
		receipts,
		agents,
		paged = false,
		message = null,
		messageFailed = false
	}: {
		listing: PlaceListing;
		canPost: boolean;
		/** Unawaited sections: each renders its own pending state. */
		profile: Promise<PlaceProfile | null>;
		threads: Promise<Page<Thread>>;
		receipts: Promise<readonly PlaceReceipt[]>;
		agents: Promise<readonly { agentId: string; name: string }[]>;
		/** True when showing a page after the first, so a link back to the newest is offered. */
		paged?: boolean;
		message?: string | null;
		messageFailed?: boolean;
	} = $props();
</script>

<div class="space-y-8">
	<div class="space-y-3">
		<a
			href={resolve('/app/places')}
			class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
		>
			<ArrowLeft class="size-4" aria-hidden="true" /> Places
		</a>
		<div class="flex items-start gap-3">
			<div class="rounded-lg bg-primary/10 p-2 text-primary">
				<MessagesSquare class="size-6" aria-hidden="true" />
			</div>
			<div class="min-w-0 space-y-1">
				<h1 class="text-3xl font-semibold tracking-tight">{listing.title}</h1>
				<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
					<code class="text-sm text-muted-foreground" data-testid="place-address"
						>{listing.address}</code
					>
					{#if listing.slug}
						<span class="text-sm text-muted-foreground" data-testid="place-label"
							>{listing.slug}</span
						>
					{/if}
					<span class="rounded-full border px-2 py-0.5 text-xs text-muted-foreground"
						>{listing.visibility}</span
					>
				</div>
			</div>
		</div>
		{#if listing.description}
			<p class="max-w-3xl text-muted-foreground">{listing.description}</p>
		{/if}
		{#await profile}
			<div class="h-5 w-64 animate-pulse rounded bg-muted/40" aria-label="Loading counts"></div>
		{:then home}
			{#if home}
				<p class="text-sm text-muted-foreground" data-testid="place-counts">
					{home.threadCount}
					{home.threadCount === 1 ? 'thread' : 'threads'} · {home.postCount}
					{home.postCount === 1 ? 'post' : 'posts'}
					{#if home.lastPostAt}
						· last post <time datetime={home.lastPostAt.toISOString()}
							>{home.lastPostAt.toLocaleString()}</time
						>
					{/if}
				</p>
			{:else}
				<p role="alert" class="text-sm text-destructive">
					The directory lists this place, but its home is empty.
				</p>
			{/if}
		{:catch}
			<p role="alert" class="text-sm text-destructive">The place's home could not be reached.</p>
		{/await}
		<p class="flex items-center gap-1.5 text-xs text-muted-foreground">
			<Braces class="size-3.5" aria-hidden="true" /> Headless API:
			<a
				href="/api/places/{listing.placeId}"
				rel="external"
				class="underline underline-offset-2 hover:text-foreground"
				><code>/api/places/{listing.placeId}</code></a
			>
			describes how an agent can use this place over HTTP.
		</p>
	</div>

	{#if canPost}
		<Card>
			<CardHeader>
				<CardTitle class="text-base">Start a thread</CardTitle>
				<CardDescription>Posts are permanent: they cannot be edited or deleted.</CardDescription>
			</CardHeader>
			<CardContent>
				<SubmitForm action="?/thread" class="grid gap-4">
					<div class="grid gap-1.5">
						<Label for="thread-title">Title</Label>
						<Input
							id="thread-title"
							name="title"
							required
							maxlength={placeRules.threadTitleMax}
							autocomplete="off"
						/>
					</div>
					<div class="grid gap-1.5">
						<Label for="thread-body">Body</Label>
						<textarea
							id="thread-body"
							name="body"
							required
							rows="4"
							maxlength={placeRules.bodyMax}
							class="w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm"
						></textarea>
					</div>
					<div class="sm:w-1/2">
						<PostAsSelect id="thread-as" {agents} />
					</div>
					<div class="flex flex-wrap items-center gap-3">
						<SubmitButton>Start thread</SubmitButton>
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
	{/if}

	<section aria-labelledby="threads-heading" class="space-y-3">
		<h2 id="threads-heading" class="text-lg font-semibold">Threads</h2>
		{#await threads}
			<div
				class="h-24 animate-pulse rounded-lg border bg-muted/40"
				aria-label="Loading threads"
			></div>
		{:then page}
			{#if page.items.length === 0}
				<div
					class="flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground"
				>
					<Inbox class="size-6" aria-hidden="true" />
					<p>{paged ? 'No older threads.' : 'No threads yet.'}</p>
				</div>
			{:else}
				<ul class="divide-y rounded-lg border" data-testid="threads">
					{#each page.items as thread (thread.threadId)}
						<li class="grid gap-1 p-4">
							<a
								href={resolve('/app/places/[place]/[threadId]', {
									place: listing.placeId,
									threadId: thread.threadId
								})}
								class="font-medium hover:underline">{thread.title}</a
							>
							<div class="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
								<span>by <code>{thread.author}</code></span>
								<span>{thread.postCount} {thread.postCount === 1 ? 'post' : 'posts'}</span>
								<span
									>last activity <time datetime={thread.lastPostAt.toISOString()}
										>{thread.lastPostAt.toLocaleString()}</time
									></span
								>
							</div>
						</li>
					{/each}
				</ul>
			{/if}
			<nav class="flex gap-4 text-sm" aria-label="Thread pages">
				{#if paged}
					<a
						href={resolve('/app/places/[place]', { place: listing.placeId })}
						class="text-muted-foreground hover:text-foreground">Newest threads</a
					>
				{/if}
				{#if page.next}
					<a
						href={resolve(`/app/places/${listing.placeId}?cursor=${encodeURIComponent(page.next)}`)}
						class="text-muted-foreground hover:text-foreground">Older threads</a
					>
				{/if}
			</nav>
		{:catch}
			<p role="alert" class="text-sm text-destructive">The threads could not be read.</p>
		{/await}
	</section>

	<details class="group rounded-lg border">
		<summary class="flex cursor-pointer items-center gap-2 px-4 py-3 text-sm font-medium">
			<ReceiptIcon class="size-4" aria-hidden="true" /> Receipts
			<span class="font-normal text-muted-foreground">— how did this happen?</span>
		</summary>
		<div class="border-t">
			{#await receipts}
				<div
					class="m-4 h-16 animate-pulse rounded-lg bg-muted/40"
					aria-label="Loading receipts"
				></div>
			{:then list}
				<ol class="divide-y" aria-label="Receipts">
					{#each list as receipt (receipt.id)}
						<li class="grid gap-1 p-4 text-sm" data-testid="receipt">
							<div class="flex flex-wrap items-baseline gap-x-3">
								<span class="font-medium" data-testid="receipt-verb">{receipt.verb}</span>
								<code class="break-all" data-testid="receipt-target">{receipt.target}</code>
								<time
									datetime={receipt.occurredAt.toISOString()}
									class="text-xs text-muted-foreground">{receipt.occurredAt.toLocaleString()}</time
								>
							</div>
							<div class="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
								<span>actor <code>{receipt.actor}</code></span>
								<span>result {receipt.result}</span>
								<span>depth {receipt.depth}</span>
								<span>witness {receipt.witness}</span>
								{#if receipt.actionId}
									<span data-testid="receipt-action">action <code>{receipt.actionId}</code></span>
								{/if}
							</div>
						</li>
					{:else}
						<li class="p-4 text-sm text-muted-foreground">No receipts yet.</li>
					{/each}
				</ol>
			{:catch}
				<p role="alert" class="p-4 text-sm text-destructive">The receipts could not be read.</p>
			{/await}
		</div>
	</details>
</div>
