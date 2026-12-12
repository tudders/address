<!--
	The owner's conversation with one agent. It owns its data after the first page: it sends through
	the page's `send` action (enhanced, never a document POST) and catches up by polling the same
	change feed the Expo app reads, `GET /api/agents/<id>/messages?after=<cursor>`. Messages are
	upserted by id, so a status change replaces the message it belongs to.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { applyAction } from '$app/forms';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import { Label } from '$lib/components/ui/label';
	import type { Page } from '$lib/shared/keyset-cursor';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { onMount, untrack } from 'svelte';
	import type { AgentAddress, AgentId } from '../domain/agent';
	import { isSettled, messageRules, type Message } from '../domain/message';

	let { agentId, agent, first }: { agentId: AgentId; agent: AgentAddress; first: Page<Message> } =
		$props();

	/** Poll quickly while a reply is owed, slowly otherwise. */
	const pollMs = { awaiting: 1000, idle: 5000 } as const;

	// Seeded once from the first page; from then on this section is the owner of its messages.
	const seed = untrack(() => first);
	let messages = $state<Message[]>([...seed.items]);
	let cursor: string | null = seed.items.at(-1)?.cursor ?? null;
	let clientId = $state(crypto.randomUUID());
	let problem = $state<string | null>(null);
	let polling = false;

	const shown = $derived(
		[...messages].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
	);
	const awaitingReply = $derived(
		messages.some((message) => message.author !== agent && !isSettled(message.status))
	);

	function upsert(message: Message) {
		const index = messages.findIndex((existing) => existing.id === message.id);
		if (index === -1) messages.push(message);
		else messages[index] = message;
	}

	type WireMessage = Omit<Message, 'createdAt'> & { createdAt: string };

	/** Reads the feed from the last cursor until it is exhausted. One poll at a time. */
	async function catchUp() {
		if (polling) return;
		polling = true;
		try {
			for (;;) {
				const query = cursor ? `?limit=200&after=${encodeURIComponent(cursor)}` : '?limit=200';
				const response = await fetch(
					`${resolve('/api/agents/[agent]/messages', { agent: agentId })}${query}`,
					{ headers: { accept: 'application/json' } }
				);
				if (!response.ok) {
					problem = 'The conversation could not be refreshed. Retrying.';
					return;
				}
				const page = (await response.json()) as { items: WireMessage[]; next: string | null };
				for (const item of page.items) upsert({ ...item, createdAt: new Date(item.createdAt) });
				cursor = page.items.at(-1)?.cursor ?? cursor;
				if (problem?.startsWith('The conversation')) problem = null;
				if (!page.next) return;
			}
		} catch {
			problem = 'The conversation could not be refreshed. Retrying.';
		} finally {
			polling = false;
		}
	}

	// The server renders times in UTC; the reader's own clock takes over once the page is theirs
	// (ADR 0002: no locale- or zone-dependent text in server HTML).
	let mounted = $state(false);
	const timeOf = (at: Date) =>
		mounted ? at.toLocaleTimeString() : `${at.toISOString().slice(11, 16)} UTC`;

	onMount(() => {
		mounted = true;
		if (seed.next) void catchUp();
	});

	$effect(() => {
		const every = awaitingReply ? pollMs.awaiting : pollMs.idle;
		const timer = setInterval(() => {
			if (document.visibilityState === 'visible') void catchUp();
		}, every);
		return () => clearInterval(timer);
	});

	// The sent message goes in at once and the poll picks up the reply. A refused send keeps the text
	// and the clientId, so pressing Send again is a retry the home recognises, never a duplicate.
	const send: SubmitFunction = () => {
		return async ({ result, formElement }) => {
			if (result.type === 'success') {
				const sent = result.data?.sent as Message | undefined;
				if (sent) upsert(sent);
				formElement.reset();
				clientId = crypto.randomUUID();
				problem = null;
				void catchUp();
			} else if (result.type === 'failure') {
				problem = String(result.data?.message ?? 'The message could not be sent.');
			} else if (result.type === 'redirect') {
				await applyAction(result);
			} else {
				problem = 'The message could not be sent. Try again.';
			}
		};
	};
</script>

<div class="rounded-lg border">
	<ol class="max-h-[28rem] space-y-3 overflow-y-auto p-4" aria-label="Messages" aria-live="polite">
		{#each shown as message (message.id)}
			{@const mine = message.author !== agent}
			<li
				class="flex flex-col gap-1 {mine ? 'items-end' : 'items-start'}"
				data-testid="chat-message"
				data-author={mine ? 'owner' : 'agent'}
			>
				{#if message.answering}
					<!-- A reply to owner mail or a webhook (stage 7): where its instruction came from. -->
					<span class="text-xs text-muted-foreground" data-testid="chat-answering"
						>{message.answering.channel === 'email'
							? `Answering your email “${message.answering.label}”`
							: `Answering webhook ${message.answering.label}`}</span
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
		{:else}
			<li class="text-center text-sm text-muted-foreground">
				No messages yet. Say something to {agent}.
			</li>
		{/each}
	</ol>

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
		</div>
	</SubmitForm>
</div>
