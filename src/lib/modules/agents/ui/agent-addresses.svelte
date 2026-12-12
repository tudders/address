<!--
	Where the outside world reaches the agent. Mail: every address the agent has given out, to whom, on
	what terms, and whether it has been taken back (ADR 0007), with a form to give out another. The
	agent decides what to share; until it acts for itself, its owner does it here, and the receipt says
	so. Webhook: its URL and the signing secret only the owner sees. The secret is never in the page:
	it is fetched when the owner asks, and shown once after a rotation. Every form is enhanced.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { Button } from '$lib/components/ui/button';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import { Input } from '$lib/components/ui/input';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { untrack } from 'svelte';
	import type { AgentId } from '../domain/agent';
	import { hookRules } from '../domain/hook';
	import { mailAddressRules, type IssuedAddress } from '../domain/mail-address';

	let {
		agentId,
		hookUrl,
		emailDomain,
		addresses,
		hook,
		canManage = true
	}: {
		agentId: AgentId;
		hookUrl: string;
		/** The agent mail domain, or null when agent email is off here. */
		emailDomain: string | null;
		/** The newest page of issued addresses. */
		addresses: readonly IssuedAddress[];
		/** Whether a secret exists, and since when. Never the secret itself. */
		hook: { createdAt: Date } | null;
		/** Only an admin issues and revokes addresses and handles the webhook secret (stage 5). */
		canManage?: boolean;
	} = $props();

	let issued = $state<IssuedAddress[]>(untrack(() => [...addresses]));
	let accept = $state<'anyone' | 'sender'>('anyone');
	let mailProblem = $state<string | null>(null);

	let createdAt = $state<Date | null>(untrack(() => hook?.createdAt ?? null));
	let secret = $state<string | null>(null);
	let revealing = $state(false);
	let problem = $state<string | null>(null);

	const emailOf = (address: IssuedAddress) =>
		emailDomain ? `${address.localPart}@${emailDomain}` : address.localPart;

	function revived(address: IssuedAddress): IssuedAddress {
		return {
			...address,
			until: address.until ? new Date(address.until) : null,
			issuedAt: new Date(address.issuedAt),
			revokedAt: address.revokedAt ? new Date(address.revokedAt) : null
		};
	}

	const issue: SubmitFunction = () => {
		return async ({ result, update }) => {
			if (result.type === 'success' && result.data?.issued) {
				issued = [revived(result.data.issued as IssuedAddress), ...issued];
				mailProblem = null;
				accept = 'anyone';
				await update({ invalidateAll: false });
			} else if (result.type === 'failure') {
				mailProblem = String(result.data?.message ?? 'The address could not be given out.');
			} else {
				mailProblem = 'The address could not be given out. Try again.';
			}
		};
	};

	const revoke: SubmitFunction = () => {
		return async ({ result }) => {
			if (result.type === 'success' && result.data?.revoked) {
				const revoked = revived(result.data.revoked as IssuedAddress);
				issued = issued.map((address) => (address.id === revoked.id ? revoked : address));
				mailProblem = null;
			} else if (result.type === 'failure') {
				mailProblem = String(result.data?.message ?? 'The address could not be revoked.');
			} else {
				mailProblem = 'The address could not be revoked. Try again.';
			}
		};
	};

	async function reveal() {
		revealing = true;
		try {
			const response = await fetch(resolve('/api/agents/[agent]/hook', { agent: agentId }), {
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
	<dd class="space-y-3">
		{#if !emailDomain}
			<p class="text-muted-foreground">Not switched on here (no agent email domain).</p>
		{/if}
		<p class="text-xs text-muted-foreground">
			Each address is given to someone or something, and can be taken back without touching the
			others. Mail from your organisation's verified addresses is an instruction; anything else is
			content.
		</p>
		<ul class="divide-y rounded-lg border" aria-label="Mail addresses">
			{#each issued as address (address.id)}
				<li class="grid gap-1 p-3" data-testid="mail-address">
					<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
						<code
							class="break-all {address.revokedAt ? 'text-muted-foreground line-through' : ''}"
							data-testid="mail-address-email">{emailOf(address)}</code
						>
						{#if address.revokedAt}
							<span class="text-xs text-muted-foreground" data-testid="mail-address-revoked"
								>revoked {address.revokedAt.toLocaleString()}</span
							>
						{:else if canManage}
							<SubmitForm action="?/revokeAddress" submit={revoke} class="ml-auto">
								<input type="hidden" name="addressId" value={address.id} />
								<SubmitButton variant="outline" size="sm">Revoke</SubmitButton>
							</SubmitForm>
						{/if}
					</div>
					<div class="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
						<span data-testid="mail-address-given-to"
							>given to <code>{address.givenTo}</code>{address.label
								? ` (${address.label})`
								: ''}</span
						>
						<span
							>{address.policy.accept === 'sender'
								? `only from ${address.policy.sender}`
								: 'from anyone'}</span
						>
						{#if address.until}<span>until {address.until.toLocaleDateString()}</span>{/if}
						<span>since {address.issuedAt.toLocaleString()}</span>
					</div>
				</li>
			{:else}
				<li class="p-3 text-muted-foreground">No addresses given out yet.</li>
			{/each}
		</ul>

		{#if canManage}
			<SubmitForm action="?/issueAddress" submit={issue} class="grid gap-2 sm:grid-cols-2">
				<label class="grid gap-1 text-xs">
					<span class="text-muted-foreground">Give an address to</span>
					<Input
						name="givenTo"
						required
						maxlength={mailAddressRules.givenToMax}
						placeholder="list:gardening-weekly, or a person's name"
					/>
				</label>
				<label class="grid gap-1 text-xs">
					<span class="text-muted-foreground">Who may write to it</span>
					<select
						name="accept"
						bind:value={accept}
						class="h-9 rounded-md border bg-background px-3 text-sm"
					>
						<option value="anyone">Anyone who has it</option>
						<option value="sender">Only one sender</option>
					</select>
				</label>
				{#if accept === 'sender'}
					<label class="grid gap-1 text-xs">
						<span class="text-muted-foreground">That sender's email</span>
						<Input name="sender" type="email" required placeholder="news@example.com" />
					</label>
				{/if}
				<label class="grid gap-1 text-xs">
					<span class="text-muted-foreground">Until (optional)</span>
					<Input name="until" type="date" />
				</label>
				<div class="sm:col-span-2">
					<SubmitButton size="sm">Give out an address</SubmitButton>
				</div>
			</SubmitForm>
		{/if}
		{#if mailProblem}<p role="alert" class="text-destructive">{mailProblem}</p>{/if}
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
		{#if canManage}
			<div class="flex flex-wrap items-center gap-2">
				{#if createdAt && !secret}
					<Button variant="outline" size="sm" loading={revealing} onclick={reveal}
						>Show secret</Button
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
		{:else}
			<p class="text-xs text-muted-foreground" data-testid="hook-admin-only">
				An organisation admin manages the secret.
			</p>
		{/if}
		{#if problem}<p role="alert" class="text-destructive">{problem}</p>{/if}
	</dd>
</dl>
