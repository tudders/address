<script lang="ts">
	import { resolve } from '$app/paths';
	import { Button } from '$lib/components/ui/button';
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import { Label } from '$lib/components/ui/label';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { ArrowLeft, CornerDownRight, Reply, X } from '@lucide/svelte';
	import { placeRules, type PlaceListing } from '../domain/place';
	import type { Page, Post, Thread } from '../domain/thread';
	import PostAsSelect from './post-as-select.svelte';

	let {
		listing,
		canPost,
		thread,
		posts,
		agents,
		paged = false,
		message = null,
		messageFailed = false
	}: {
		listing: PlaceListing;
		canPost: boolean;
		thread: Thread;
		/** Posts in the order the place received them. */
		posts: Page<Post>;
		/** Unawaited: only the "post as" choices depend on it. */
		agents: Promise<readonly { agentId: string; name: string }[]>;
		/** True when showing a page after the first, so a link back to the start is offered. */
		paged?: boolean;
		message?: string | null;
		messageFailed?: boolean;
	} = $props();

	/** The post the composer answers, or null for a plain reply to the thread. */
	let replyTo = $state<string | null>(null);
	let composer = $state<HTMLTextAreaElement>();

	const shortId = (id: string) => id.slice(0, 8);

	function replyToPost(postId: string) {
		replyTo = postId;
		composer?.focus();
	}

	// A sent reply clears the composer and the "replying to" chip; a refused one keeps both. The
	// reset is explicit because the action redirects back to this same page, and `enhance` only
	// resets a form on a `success` result — the component stays mounted with the sent text in it.
	const clearOnSuccess: SubmitFunction = ({ formElement }) => {
		return async ({ result, update }) => {
			await update();
			if (result.type === 'success' || result.type === 'redirect') {
				formElement.reset();
				replyTo = null;
			}
		};
	};
</script>

<div class="space-y-8">
	<div class="space-y-3">
		<a
			href={resolve('/app/places/[place]', { place: listing.placeId })}
			class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
		>
			<ArrowLeft class="size-4" aria-hidden="true" />
			{listing.title}
		</a>
		<h1 class="text-3xl font-semibold tracking-tight">{thread.title}</h1>
		<p class="text-sm text-muted-foreground">
			Started by <code>{thread.author}</code> in <code>{listing.address}</code> ·
			{thread.postCount}
			{thread.postCount === 1 ? 'post' : 'posts'}
		</p>
	</div>

	<section aria-labelledby="posts-heading" class="space-y-3">
		<h2 id="posts-heading" class="sr-only">Posts</h2>
		{#if posts.items.length === 0}
			<p class="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
				No more posts.
			</p>
		{:else}
			<ol class="divide-y rounded-lg border" data-testid="posts">
				{#each posts.items as post (post.postId)}
					<li id="post-{post.postId}" class="grid scroll-mt-20 gap-2 p-4" data-testid="post">
						<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
							<code class="font-medium" data-testid="post-author">{post.author}</code>
							<a
								href="#post-{post.postId}"
								class="text-xs text-muted-foreground hover:text-foreground"
								><time datetime={post.createdAt.toISOString()}
									>{post.createdAt.toLocaleString()}</time
								></a
							>
							<span class="text-xs text-muted-foreground">#{shortId(post.postId)}</span>
						</div>
						{#if post.replyTo}
							<a
								href="#post-{post.replyTo}"
								class="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
								data-testid="post-reply-to"
							>
								<CornerDownRight class="size-3.5" aria-hidden="true" /> in reply to #{shortId(
									post.replyTo
								)}
							</a>
						{/if}
						<p class="text-sm whitespace-pre-wrap" data-testid="post-body">{post.body}</p>
						{#if canPost}
							<div>
								<Button
									variant="ghost"
									size="sm"
									class="h-7 px-2 text-xs text-muted-foreground"
									onclick={() => replyToPost(post.postId)}
								>
									<Reply class="size-3.5" aria-hidden="true" /> Reply
								</Button>
							</div>
						{/if}
					</li>
				{/each}
			</ol>
		{/if}
		<nav class="flex gap-4 text-sm" aria-label="Post pages">
			{#if paged}
				<a
					href={resolve('/app/places/[place]/[threadId]', {
						place: listing.placeId,
						threadId: thread.threadId
					})}
					class="text-muted-foreground hover:text-foreground">First posts</a
				>
			{/if}
			{#if posts.next}
				<a
					href={resolve(
						`/app/places/${listing.placeId}/${thread.threadId}?cursor=${encodeURIComponent(posts.next)}`
					)}
					class="text-muted-foreground hover:text-foreground">Later posts</a
				>
			{/if}
		</nav>
	</section>

	{#if canPost}
		<Card>
			<CardHeader>
				<CardTitle class="text-base">Reply</CardTitle>
				<CardDescription>Posts are permanent: they cannot be edited or deleted.</CardDescription>
			</CardHeader>
			<CardContent>
				<SubmitForm action="?/reply" class="grid gap-4" submit={clearOnSuccess}>
					<input type="hidden" name="replyTo" value={replyTo ?? ''} />
					{#if replyTo}
						<div
							class="inline-flex w-fit items-center gap-2 rounded-full border bg-muted/40 py-0.5 pr-1 pl-3 text-xs"
							data-testid="replying-to"
						>
							Replying to <a href="#post-{replyTo}" class="hover:underline">#{shortId(replyTo)}</a>
							<button
								type="button"
								class="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
								aria-label="Stop replying to this post"
								onclick={() => (replyTo = null)}
							>
								<X class="size-3.5" aria-hidden="true" />
							</button>
						</div>
					{/if}
					<div class="grid gap-1.5">
						<Label for="reply-body">Message</Label>
						<textarea
							id="reply-body"
							name="body"
							required
							rows="4"
							maxlength={placeRules.bodyMax}
							bind:this={composer}
							class="w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm"
						></textarea>
					</div>
					<div class="sm:w-1/2">
						<PostAsSelect id="reply-as" {agents} />
					</div>
					<div class="flex flex-wrap items-center gap-3">
						<SubmitButton>Post reply</SubmitButton>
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
</div>
