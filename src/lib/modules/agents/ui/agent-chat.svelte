<!--
	The conversation with one agent. It owns its data after the first read: it sends through the
	page's `send` action (enhanced, never a document POST) and receives on the agent's live socket
	(agents stage 8): every message and status change is pushed, and the reply appears as it is
	written, then is replaced by the stored reply. Only while no socket is open does it poll the
	change feed the Expo app reads, `GET /api/agents/<id>/messages?after=<cursor>`. It opens on the
	latest messages and loads earlier ones 50 at a time. The rules are in `chat-state.svelte.ts`.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { applyAction } from '$app/forms';
	import { Button } from '$lib/components/ui/button';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import { Label } from '$lib/components/ui/label';
	import { Spinner } from '$lib/components/ui/spinner';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { onMount, tick, untrack } from 'svelte';
	import type { AgentAddress, AgentId } from '../domain/agent';
	import { liveCloseCodes } from '../domain/live';
	import { messageRules, type Message, type MessageAnswering } from '../domain/message';
	import type { LatestMessages } from '../ports/agent-homes';
	import { ChatState } from './chat-state.svelte';
	import type { LiveChannel } from './live-channel.svelte';

	let {
		agentId,
		agent,
		first,
		live
	}: {
		agentId: AgentId;
		agent: AgentAddress;
		/** The latest messages and the feed's head, from the page's one first read. */
		first: LatestMessages;
		/** The page's socket to this agent's home. The chat starts it, from its own cursor. */
		live: LiveChannel;
	} = $props();

	// Seeded once from the first read; from then on this section is the owner of its messages.
	const chat = untrack(
		() =>
			new ChatState({
				agent,
				first,
				live,
				urls: {
					feed: resolve('/api/agents/[agent]/messages', { agent: agentId }),
					latest: resolve('/api/agents/[agent]/messages/latest', { agent: agentId })
				}
			})
	);
	let clientId = $state(crypto.randomUUID());
	let sendProblem = $state<string | null>(null);

	const shown = $derived(
		[...chat.messages].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
	);
	const problem = $derived(sendProblem ?? chat.problem);

	/** Where a reply's instruction came from, when it was not chat (stage 7): its header. */
	const answeringText = (answering: MessageAnswering) =>
		answering.channel === 'email'
			? `Answering your email “${answering.label}”`
			: `Answering webhook ${answering.label}`;

	// The server renders times in UTC; the reader's own clock takes over once the page is theirs
	// (ADR 0002: no locale- or zone-dependent text in server HTML).
	let mounted = $state(false);
	const timeOf = (at: Date) =>
		mounted ? at.toLocaleTimeString() : `${at.toISOString().slice(11, 16)} UTC`;

	onMount(() => {
		mounted = true;
		return chat.start();
	});

	// The fallback, and only that: no timer exists while the socket is open. Derived, so the timer
	// is replaced when the cadence changes and not every time a message does.
	const pollEvery = $derived(chat.pollMs);
	$effect(() => {
		const every = pollEvery;
		if (every === null) return;
		const timer = setInterval(() => {
			if (document.visibilityState === 'visible' && navigator.onLine) void chat.poll();
		}, every);
		return () => clearInterval(timer);
	});

	// The list opens on its newest message and follows new ones while the reader is at the bottom.
	// A reader who scrolled up is left where they are.
	let list = $state<HTMLDivElement>();
	let atBottom = true;
	const tail = $derived(
		`${shown.length}:${shown.at(-1)?.id}:${chat.previews.reduce((n, p) => n + p.text.length, 0)}`
	);
	$effect(() => {
		void tail;
		if (list && atBottom) list.scrollTop = list.scrollHeight;
	});
	function followed() {
		if (list) atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
	}

	/** Adds the page above without moving what the reader is looking at. */
	async function loadEarlier() {
		const fromBottom = list ? list.scrollHeight - list.scrollTop : 0;
		await chat.loadEarlier();
		await tick();
		if (list) list.scrollTop = list.scrollHeight - fromBottom;
	}

	// The sent message goes in at once; the socket (or the poll, without one) brings what follows. A
	// refused send keeps the text and the clientId, so pressing Send again is a retry the home
	// recognises, never a duplicate.
	const send: SubmitFunction = () => {
		return async ({ result, formElement }) => {
			if (result.type === 'success') {
				const sent = result.data?.sent as Message | undefined;
				if (sent) chat.sent(sent);
				formElement.reset();
				clientId = crypto.randomUUID();
				sendProblem = null;
				atBottom = true;
				void chat.poll();
			} else if (result.type === 'failure') {
				sendProblem = String(result.data?.message ?? 'The message could not be sent.');
			} else if (result.type === 'redirect') {
				await applyAction(result);
			} else {
				sendProblem = 'The message could not be sent. Try again.';
			}
		};
	};
</script>

<div class="rounded-lg border">
	<div class="max-h-[28rem] overflow-y-auto p-4" bind:this={list} onscroll={followed}>
		{#if chat.older}
			<div class="mb-3 flex justify-center">
				<Button variant="ghost" size="sm" loading={chat.loadingEarlier} onclick={loadEarlier}>
					Load earlier messages
				</Button>
			</div>
		{/if}
		<ol class="space-y-3" aria-label="Messages" aria-live="polite">
			{#each shown as message (message.id)}
				{@const mine = message.author !== agent}
				<li
					class="flex flex-col gap-1 {mine ? 'items-end' : 'items-start'}"
					data-testid="chat-message"
					data-author={mine ? 'owner' : 'agent'}
					data-message-id={message.id}
				>
					{#if message.answering}
						<!-- A reply to owner mail or a webhook (stage 7): where its instruction came from. -->
						<span class="text-xs text-muted-foreground" data-testid="chat-answering"
							>{answeringText(message.answering)}</span
						>
					{/if}
					<p
						class="max-w-[85%] rounded-lg px-3 py-2 text-sm whitespace-pre-wrap {mine
							? 'bg-primary text-primary-foreground'
							: 'bg-muted'}"
						data-testid="chat-body"
					>
						{message.body}
					</p>
					<span class="text-xs text-muted-foreground">
						<code>{message.author}</code> ·
						<time datetime={message.createdAt.toISOString()}>{timeOf(message.createdAt)}</time>
						{#if mine}
							· <span data-testid="chat-status">{message.status}</span>
						{/if}
						{#if message.reason}
							· {message.reason}
						{/if}
					</span>
				</li>
			{/each}
			{#each chat.previews as preview (preview.causeId)}
				<!--
					The reply as it is written: a preview, replaced by the stored reply when it settles.
					`aria-busy` keeps a screen reader from reading it word by word.
				-->
				<li
					class="flex flex-col items-start gap-1"
					data-testid="chat-preview"
					data-cause-id={preview.causeId}
					aria-busy="true"
				>
					{#if preview.answering}
						<span class="text-xs text-muted-foreground" data-testid="chat-answering"
							>{answeringText(preview.answering)}</span
						>
					{/if}
					<p
						class="max-w-[85%] rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap"
						data-testid="chat-preview-body"
					>
						{preview.text}
					</p>
					<span class="text-xs text-muted-foreground"><code>{agent}</code> · writing…</span>
				</li>
			{/each}
			{#if shown.length === 0 && chat.previews.length === 0}
				<li class="text-center text-sm text-muted-foreground">
					No messages yet. Say something to {agent}.
				</li>
			{/if}
		</ol>
	</div>

	<SubmitForm action="?/send" class="grid gap-2 border-t p-4" submit={send}>
		<input type="hidden" name="clientId" value={clientId} />
		<Label for="chat-body" class="sr-only">Message</Label>
		<textarea
			id="chat-body"
			name="body"
			required
			rows="2"
			maxlength={messageRules.bodyMax}
			placeholder="Message {agent}"
			class="w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm"
		></textarea>
		<div class="flex flex-wrap items-center gap-3">
			<SubmitButton>Send</SubmitButton>
			{#if problem}
				<p role="alert" class="text-sm text-destructive">{problem}</p>
			{/if}
			<!-- How the conversation is kept up to date. `data-state` is the socket's own state. -->
			<span
				class="ml-auto inline-flex items-center gap-2 text-xs text-muted-foreground"
				data-testid="chat-live"
				data-state={live.status}
			>
				{#if live.status === 'open'}
					<span class="size-1.5 rounded-full bg-primary" aria-hidden="true"></span> Live
				{:else if live.lost}
					<span role="status" class="inline-flex items-center gap-2">
						<Spinner class="size-3" role="presentation" aria-hidden="true" /> Reconnecting…
					</span>
				{/if}
			</span>
		</div>
		{#if chat.stopped}
			<!-- The viewer may no longer read this conversation: nothing reconnects and nothing polls. -->
			<p role="alert" class="text-sm text-destructive" data-testid="chat-stopped">
				{chat.stopped.message}
				{#if chat.stopped.code === liveCloseCodes.unauthenticated}
					<a class="underline underline-offset-4" href={resolve('/login')}>Sign in</a>
				{/if}
			</p>
		{/if}
	</SubmitForm>
</div>
