<!--
	The agent's webhooks (agents stage 7): each given to one outside system, with its own secret,
	trust, scope, and daily cap, and each taken back on its own. Every member sees the list; only an
	admin issues and revokes. A hook's secret is shown once, in the answer that issued it, and never
	read back: it is not in the page or the list. The legacy hook (from before stage 7) is content only;
	its admin can still read its secret, to move a sender off it. Every form is enhanced.
-->
<script lang="ts" module>
	import type { HookScope, HookTrust } from '../domain/hook';

	/** A hook as the page shows it: the wire shape (models.md, "Wire"), never with its secret. */
	export interface HookEntry {
		readonly id: string;
		readonly url: string;
		readonly givenTo: string;
		readonly label: string | null;
		readonly trust: HookTrust;
		readonly scope: HookScope | null;
		readonly dailyTurns: number | null;
		readonly turnsToday: number;
		readonly scheme: 'v1' | 'legacy';
		readonly issuedAt: Date;
		readonly revokedAt: Date | null;
		readonly lastDeliveryAt: Date | null;
	}
</script>

<script lang="ts">
	import { resolve } from '$app/paths';
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import { Input } from '$lib/components/ui/input';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { untrack } from 'svelte';
	import type { AgentId } from '../domain/agent';
	import { hookRules, hookTools, legacyHookId } from '../domain/hook';

	let {
		agentId,
		hooks,
		canManage = true
	}: {
		agentId: AgentId;
		/** The newest page of issued hooks, revoked ones included. */
		hooks: readonly HookEntry[];
		/** Only an admin issues and revokes hooks (`agent: manage`). */
		canManage?: boolean;
	} = $props();

	let issued = $state<HookEntry[]>(untrack(() => [...hooks]));
	let trust = $state<HookTrust>('content');
	let problem = $state<string | null>(null);
	/** The secret of the hook just issued: shown until the page is left, and never again. */
	let fresh = $state<{ hookId: string; secret: string } | null>(null);
	let legacySecret = $state<string | null>(null);
	let revealing = $state(false);

	function revived(hook: HookEntry): HookEntry {
		return {
			...hook,
			issuedAt: new Date(hook.issuedAt),
			revokedAt: hook.revokedAt ? new Date(hook.revokedAt) : null,
			lastDeliveryAt: hook.lastDeliveryAt ? new Date(hook.lastDeliveryAt) : null
		};
	}

	const toolNames: Record<string, string> = { create_forum: 'create forums', post: 'post' };

	const issue: SubmitFunction = () => {
		return async ({ result, formElement }) => {
			if (result.type === 'success' && result.data?.issuedHook) {
				const hook = revived(result.data.issuedHook as HookEntry);
				issued = [hook, ...issued.filter((existing) => existing.id !== hook.id)];
				fresh = { hookId: hook.id, secret: String(result.data.secret) };
				problem = null;
				trust = 'content';
				formElement.reset();
			} else if (result.type === 'failure') {
				problem = String(result.data?.message ?? 'The webhook could not be issued.');
			} else {
				problem = 'The webhook could not be issued. Try again.';
			}
		};
	};

	const revoke: SubmitFunction = () => {
		return async ({ result }) => {
			if (result.type === 'success' && result.data?.revokedHook) {
				const revoked = revived(result.data.revokedHook as HookEntry);
				issued = issued.map((hook) => (hook.id === revoked.id ? revoked : hook));
				if (fresh?.hookId === revoked.id) fresh = null;
				if (revoked.id === legacyHookId) legacySecret = null;
				problem = null;
			} else if (result.type === 'failure') {
				problem = String(result.data?.message ?? 'The webhook could not be revoked.');
			} else {
				problem = 'The webhook could not be revoked. Try again.';
			}
		};
	};

	async function revealLegacy() {
		revealing = true;
		try {
			const response = await fetch(resolve('/api/agents/[agent]/hook', { agent: agentId }), {
				headers: { accept: 'application/json' }
			});
			if (!response.ok) {
				problem = 'The secret could not be read. Try again.';
				return;
			}
			legacySecret = ((await response.json()) as { secret: string }).secret;
			problem = null;
		} catch {
			problem = 'The secret could not be read. Try again.';
		} finally {
			revealing = false;
		}
	}
</script>

<div class="space-y-3 text-sm">
	<p class="text-xs text-muted-foreground">
		Each webhook is given to one outside system and can be taken back without touching the others. A
		<strong>content</strong> webhook's deliveries are stored and read, and never make the agent act.
		An <strong>instruction</strong> webhook may ask for the tools and places in its scope, up to its daily
		cap; whatever it asks for is treated as relayed text, so creating anything still waits for an admin.
	</p>

	{#if fresh}
		<div class="space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-3" role="status">
			<p class="font-medium">Copy this secret now. It is not shown again.</p>
			<code class="block rounded bg-muted px-2 py-1 break-all" data-testid="hook-secret"
				>{fresh.secret}</code
			>
			<p class="text-xs text-muted-foreground">
				Sign each delivery as Standard Webhooks v1: send <code>{hookRules.headers.id}</code> (a
				unique id per delivery), <code>{hookRules.headers.timestamp}</code> (Unix seconds, within
				five minutes of now), and <code>{hookRules.headers.signature}</code>:
				<code>v1,</code> and the base64 HMAC-SHA256 of <code>id.timestamp.body</code>, keyed by the
				bytes the secret encodes after <code>whsec_</code>. The published Standard Webhooks
				libraries do this.
			</p>
		</div>
	{/if}

	<ul class="divide-y rounded-lg border" aria-label="Webhooks">
		{#each issued as hook (hook.id)}
			<li class="grid gap-1 p-3" data-testid="hook" data-hook-id={hook.id}>
				<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
					<span
						class="font-medium {hook.revokedAt ? 'text-muted-foreground line-through' : ''}"
						data-testid="hook-given-to">{hook.givenTo}</span
					>
					{#if hook.label}<span class="text-xs text-muted-foreground">({hook.label})</span>{/if}
					<Badge
						variant={hook.trust === 'instruction' ? 'default' : 'secondary'}
						data-testid="hook-trust">{hook.trust}</Badge
					>
					{#if hook.revokedAt}
						<span class="text-xs text-muted-foreground" data-testid="hook-revoked"
							>revoked {hook.revokedAt.toLocaleString()}</span
						>
					{:else if canManage}
						<SubmitForm action="?/revokeHook" submit={revoke} class="ml-auto">
							<input type="hidden" name="hookId" value={hook.id} />
							<SubmitButton variant="outline" size="sm">Revoke</SubmitButton>
						</SubmitForm>
					{/if}
				</div>
				<code class="text-xs break-all text-muted-foreground" data-testid="hook-url"
					>POST {hook.url}</code
				>
				{#if hook.id === legacyHookId}
					<p class="text-xs text-muted-foreground" data-testid="hook-legacy">
						Webhook from before stage 7: content only. Issue a new one to let it instruct.
					</p>
					{#if canManage && !hook.revokedAt}
						{#if legacySecret}
							<code
								class="block rounded bg-muted px-2 py-1 break-all"
								data-testid="hook-legacy-secret">{legacySecret}</code
							>
						{:else}
							<div>
								<Button variant="outline" size="sm" loading={revealing} onclick={revealLegacy}
									>Show secret</Button
								>
							</div>
						{/if}
					{/if}
				{/if}
				<div class="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
					{#if hook.scope}
						<span data-testid="hook-scope"
							>may {hook.scope.tools.map((tool) => toolNames[tool] ?? tool).join(' and ')}{hook
								.scope.places.length
								? ` in ${hook.scope.places.length} ${hook.scope.places.length === 1 ? 'place' : 'places'}`
								: ''}</span
						>
					{/if}
					{#if hook.dailyTurns !== null}
						<span data-testid="hook-cap">{hook.turnsToday} of {hook.dailyTurns} turns today</span>
					{/if}
					<span>since {hook.issuedAt.toLocaleString()}</span>
					{#if hook.lastDeliveryAt}<span>last delivery {hook.lastDeliveryAt.toLocaleString()}</span
						>{/if}
				</div>
			</li>
		{:else}
			<li class="p-3 text-muted-foreground">No webhooks given out yet.</li>
		{/each}
	</ul>

	{#if canManage}
		<SubmitForm action="?/issueHook" submit={issue} class="grid gap-2 sm:grid-cols-2">
			<label class="grid gap-1 text-xs">
				<span class="text-muted-foreground">Give a webhook to</span>
				<Input
					name="givenTo"
					required
					maxlength={hookRules.givenToMax}
					placeholder="Zapier: allotment form"
				/>
			</label>
			<label class="grid gap-1 text-xs">
				<span class="text-muted-foreground">What it may do</span>
				<select
					name="trust"
					bind:value={trust}
					class="h-9 rounded-md border bg-background px-3 text-sm"
				>
					<option value="content">Content: stored and read, never acts</option>
					<option value="instruction">Instruction: may ask, within a scope</option>
				</select>
			</label>
			{#if trust === 'instruction'}
				<fieldset class="grid gap-1 text-xs">
					<legend class="text-muted-foreground">Tools it may ask for</legend>
					<div class="flex flex-wrap gap-3">
						{#each hookTools as tool (tool)}
							<label class="inline-flex items-center gap-1">
								<input type="checkbox" name="tools" value={tool} checked={tool === 'post'} />
								{toolNames[tool]}
							</label>
						{/each}
					</div>
				</fieldset>
				<label class="grid gap-1 text-xs">
					<span class="text-muted-foreground">Places it may post in (comma separated)</span>
					<Input name="places" placeholder="allotment-swap, seed-library" />
				</label>
				<label class="grid gap-1 text-xs">
					<span class="text-muted-foreground">Turns a day</span>
					<Input
						name="dailyTurns"
						type="number"
						min={hookRules.dailyTurns.min}
						max={hookRules.dailyTurns.max}
						value={String(hookRules.dailyTurns.default)}
					/>
				</label>
			{/if}
			<label class="grid gap-1 text-xs">
				<span class="text-muted-foreground">Label (optional)</span>
				<Input name="label" maxlength={hookRules.labelMax} />
			</label>
			<div class="sm:col-span-2">
				<SubmitButton size="sm">Give out a webhook</SubmitButton>
			</div>
		</SubmitForm>
	{:else}
		<p class="text-xs text-muted-foreground" data-testid="hook-admin-only">
			An organisation admin issues and revokes webhooks.
		</p>
	{/if}
	{#if problem}<p role="alert" class="text-destructive">{problem}</p>{/if}
</div>
