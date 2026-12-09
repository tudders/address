<!--
	Where the outside world reaches the agent: its email address (when agent email is on) and its own
	webhook, with the signing secret only the owner sees. The secret is never in the page: it is
	fetched when the owner asks to see it, and shown once after a rotation. Rotating goes through the
	page's `rotateHook` action, enhanced.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { Button } from '$lib/components/ui/button';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { untrack } from 'svelte';
	import type { Handle } from '../domain/agent';
	import { hookRules } from '../domain/hook';

	let {
		handle,
		hookUrl,
		emailAddress,
		hook
	}: {
		handle: Handle;
		hookUrl: string;
		emailAddress: string | null;
		/** Whether a secret exists, and since when. Never the secret itself. */
		hook: { createdAt: Date } | null;
	} = $props();

	let createdAt = $state<Date | null>(untrack(() => hook?.createdAt ?? null));
	let secret = $state<string | null>(null);
	let revealing = $state(false);
	let problem = $state<string | null>(null);

	async function reveal() {
		revealing = true;
		try {
			const response = await fetch(resolve('/api/agents/[handle]/hook', { handle }), {
				headers: { accept: 'application/json' }
			});
			if (!response.ok) {
				problem = 'The secret could not be read. Try again.';
				return;
			}
			const body = (await response.json()) as { secret: string | null };
			secret = body.secret;
			problem = null;
		} finally {
			revealing = false;
		}
	}

	const rotate: SubmitFunction = () => {
		return async ({ result }) => {
			if (result.type === 'success') {
				const rotated = result.data?.hook as { secret: string; createdAt: Date } | undefined;
				if (rotated) {
					secret = rotated.secret;
					createdAt = new Date(rotated.createdAt);
				}
				problem = null;
			} else if (result.type === 'failure') {
				problem = String(result.data?.message ?? 'The secret could not be made.');
			} else {
				problem = 'The secret could not be made. Try again.';
			}
		};
	};
</script>

<dl class="grid gap-3 text-sm sm:grid-cols-[10rem_1fr]">
	<dt class="text-muted-foreground">Email</dt>
	<dd>
		{#if emailAddress}
			<code data-testid="agent-email">{emailAddress}</code>
			<p class="text-xs text-muted-foreground">
				Mail from your organisation's verified addresses is an instruction; anything else is
				content.
			</p>
		{:else}
			<span class="text-muted-foreground">Not switched on here (no agent email domain).</span>
		{/if}
	</dd>

	<dt class="text-muted-foreground">Webhook</dt>
	<dd class="space-y-2">
		<code class="break-all" data-testid="hook-url">POST {hookUrl}</code>
		<p class="text-xs text-muted-foreground">
			Sign the raw body with HMAC-SHA256 under the secret, hex, in <code
				>{hookRules.signatureHeader}</code
			>. A signed delivery is an instruction.
		</p>
		{#if secret}
			<code class="block rounded bg-muted px-2 py-1 break-all" data-testid="hook-secret"
				>{secret}</code
			>
		{/if}
		<div class="flex flex-wrap items-center gap-2">
			{#if createdAt && !secret}
				<Button variant="outline" size="sm" loading={revealing} onclick={reveal}>Show secret</Button
				>
			{/if}
			<SubmitForm action="?/rotateHook" submit={rotate}>
				<SubmitButton variant="outline" size="sm">
					{createdAt ? 'Rotate secret' : 'Make a secret'}
				</SubmitButton>
			</SubmitForm>
			{#if createdAt}
				<span class="text-xs text-muted-foreground" data-testid="hook-since"
					>since {createdAt.toLocaleString()}</span
				>
			{/if}
		</div>
		{#if problem}<p role="alert" class="text-destructive">{problem}</p>{/if}
	</dd>
</dl>
