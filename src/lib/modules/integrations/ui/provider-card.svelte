<script lang="ts">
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
	import { ExternalLink, KeyRound, ListChecks, Plug, RefreshCw, Webhook } from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import { isDirectCredentialAuth, requiredCredentialFields } from '../domain/credential-fields';
	import type { IntegrationManifest } from '../domain/integration-manifest';

	let {
		provider,
		connectedCount,
		disabled = false
	}: {
		provider: IntegrationManifest;
		/** How many connections this tenant already holds for this provider. */
		connectedCount: number;
		disabled?: boolean;
	} = $props();

	const fields = $derived(requiredCredentialFields(provider.auth));
	const directCredentials = $derived(isDirectCredentialAuth(provider.auth) && fields.length > 0);
	const redirectFlow = $derived(
		provider.auth.type === 'oauth2' && provider.auth.flow === 'authorization-code'
	);
	const scopes = $derived(provider.auth.type === 'oauth2' ? provider.auth.scopes : []);
</script>

<!-- Detail that would otherwise make the card too tall to tile three across: summarised as a count,
     revealed on hover and on keyboard focus so it stays reachable without a pointer. -->
{#snippet disclosure(id: string, label: Snippet, items: Snippet)}
	<span class="group inline-flex">
		<button
			type="button"
			class="flex cursor-help items-center gap-1.5 rounded-sm underline decoration-dotted underline-offset-4 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
			aria-describedby={id}
		>
			{@render label()}
		</button>
		<span
			{id}
			role="tooltip"
			class="pointer-events-none invisible absolute inset-x-0 top-full z-20 mt-2 rounded-lg border bg-popover p-3 text-left text-popover-foreground opacity-0 shadow-md transition-opacity group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100"
		>
			{@render items()}
		</span>
	</span>
{/snippet}

{#snippet authLabel()}
	<KeyRound class="size-3.5" aria-hidden="true" />
	{#if provider.auth.type === 'api-key'}
		API key
	{:else if provider.auth.type === 'oauth2'}
		OAuth · {scopes.length} scope{scopes.length === 1 ? '' : 's'}
	{:else}
		Custom credential flow
	{/if}
{/snippet}

{#snippet scopeList()}
	<span class="block text-xs font-medium">Scopes requested</span>
	<ul class="mt-2 space-y-1">
		{#each scopes as scope (scope)}
			<li><code class="text-xs">{scope}</code></li>
		{/each}
	</ul>
{/snippet}

{#snippet operationLabel()}
	<ListChecks class="size-3.5" aria-hidden="true" />
	{provider.operations.length} operation{provider.operations.length === 1 ? '' : 's'}
{/snippet}

{#snippet operationList()}
	<span class="block text-xs font-medium">Operations exposed</span>
	<ul class="mt-2 space-y-2">
		{#each provider.operations as operation (operation.id)}
			<li>
				<code class="text-xs font-medium">{operation.id}</code>
				<span class="block text-xs text-muted-foreground">{operation.summary}</span>
			</li>
		{/each}
	</ul>
{/snippet}

<!-- overflow-visible so a hover disclosure can escape the card; raised while hovered or focused so it
     is not painted over by a card later in the grid. -->
<Card class="relative overflow-visible focus-within:z-30 hover:z-30">
	<CardHeader>
		<div class="flex items-start gap-3">
			<div class="rounded-lg bg-primary/10 p-2 text-primary">
				<Plug class="size-5" aria-hidden="true" />
			</div>
			<div class="min-w-0 flex-1">
				<CardTitle class="text-base">{provider.displayName}</CardTitle>
				{#if connectedCount > 0}
					<CardDescription>{connectedCount} connected</CardDescription>
				{/if}
			</div>
		</div>
	</CardHeader>
	<CardContent class="flex flex-col gap-4">
		<!-- relative so a disclosure panel spans the card width instead of overflowing the viewport -->
		<div class="relative flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
			{#if scopes.length > 0}
				{@render disclosure(`${provider.id}-scopes`, authLabel, scopeList)}
			{:else}
				<span class="flex items-center gap-1.5">{@render authLabel()}</span>
			{/if}
			{#if provider.operations.length > 0}
				{@render disclosure(`${provider.id}-operations`, operationLabel, operationList)}
			{/if}
			{#if provider.webhooks}
				<span class="flex items-center gap-1.5">
					<Webhook class="size-3.5" aria-hidden="true" />Webhooks
				</span>
			{/if}
			{#if provider.polling}
				<span class="flex items-center gap-1.5">
					<RefreshCw class="size-3.5" aria-hidden="true" />Polling
				</span>
			{/if}
		</div>

		<div class="flex flex-wrap gap-2">
			{#each provider.capabilities as capability (capability)}
				<span class="rounded-full border px-2 py-0.5 text-[10px] tracking-wide uppercase">
					{capability}
				</span>
			{/each}
		</div>

		<div>
			{#if directCredentials}
				<SubmitForm action="?/connect" class="grid gap-3 rounded-lg border bg-muted/30 p-4">
					<input type="hidden" name="providerId" value={provider.id} />
					<div class="grid gap-1.5">
						<Label for="{provider.id}-name">Name this connection</Label>
						<Input
							id="{provider.id}-name"
							name="displayName"
							placeholder={provider.displayName}
							autocomplete="off"
						/>
					</div>
					{#each fields as field (field)}
						<div class="grid gap-1.5">
							<Label for="{provider.id}-{field}">{field}</Label>
							<!-- type=password so the value is not shoulder-readable; it is posted once and
							     stored encrypted, and never sent back to the browser. -->
							<Input
								id="{provider.id}-{field}"
								name="credential.{field}"
								type="password"
								autocomplete="off"
								required
							/>
						</div>
					{/each}
					<div class="flex flex-wrap items-center gap-3">
						<SubmitButton size="sm" {disabled}>Connect</SubmitButton>
						<span class="text-xs text-muted-foreground">
							Verified with {provider.displayName} before it is stored.
						</span>
					</div>
				</SubmitForm>
			{:else if redirectFlow}
				<!-- `external`: the action redirects to the provider's own authorize URL, so the browser
				     has to leave the app. `use:enhance` would route that redirect through `goto`, which
				     refuses external URLs. -->
				<SubmitForm action="?/authorize" class="rounded-lg border bg-muted/30 p-4" external>
					<input type="hidden" name="providerId" value={provider.id} />
					<div class="flex flex-wrap items-center gap-3">
						<SubmitButton size="sm" {disabled}>
							Connect with {provider.displayName}
							<ExternalLink class="size-3.5" aria-hidden="true" />
						</SubmitButton>
						<span class="text-xs text-muted-foreground">
							Opens {provider.displayName} to approve access. No credentials are entered here.
						</span>
					</div>
				</SubmitForm>
			{:else}
				<p class="rounded-lg border border-dashed px-4 py-3 text-sm text-muted-foreground">
					{provider.displayName} uses a credential flow this app cannot complete yet.
				</p>
			{/if}
		</div>
	</CardContent>
</Card>
