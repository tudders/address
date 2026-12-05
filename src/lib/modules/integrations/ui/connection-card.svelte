<script lang="ts">
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { CircleAlert, CircleCheck, CircleSlash } from '@lucide/svelte';
	import { canExecute, type ConnectionSummary } from '../domain/connection';
	import type { IntegrationManifest } from '../domain/integration-manifest';
	import { requiredCredentialFields } from '../domain/credential-fields';

	let {
		connection,
		provider
	}: {
		connection: ConnectionSummary;
		/** The manifest behind this connection, or undefined if the provider was removed. */
		provider: IntegrationManifest | undefined;
	} = $props();

	const fields = $derived(provider ? requiredCredentialFields(provider.auth) : []);
	const redirectFlow = $derived(
		provider?.auth.type === 'oauth2' && provider.auth.flow === 'authorization-code'
	);
	const active = $derived(canExecute(connection));
	const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });

	const statusCopy: Record<ConnectionSummary['status'], string> = {
		active: 'Working',
		expired: 'Credentials expired',
		revoked: 'Revoked',
		error: 'Needs reconnecting'
	};
</script>

<div class="flex flex-col gap-3 rounded-xl border p-4">
	<div class="flex items-start gap-3">
		<div
			class="rounded-lg p-2 {active
				? 'bg-primary/10 text-primary'
				: 'bg-muted text-muted-foreground'}"
		>
			{#if active}
				<CircleCheck class="size-4" aria-hidden="true" />
			{:else if connection.status === 'revoked'}
				<CircleSlash class="size-4" aria-hidden="true" />
			{:else}
				<CircleAlert class="size-4" aria-hidden="true" />
			{/if}
		</div>
		<div class="min-w-0 flex-1">
			<p class="truncate text-sm font-medium">{connection.displayName}</p>
			<p class="text-xs text-muted-foreground">
				{provider?.displayName ?? connection.providerId} · {statusCopy[connection.status]} · added
				{dateFormat.format(new Date(connection.createdAt))}
			</p>
		</div>
	</div>

	{#if connection.status !== 'revoked'}
		<div class="flex flex-wrap gap-2">
			<SubmitForm action="?/test">
				<input type="hidden" name="connectionId" value={connection.id} />
				<SubmitButton variant="outline" size="sm">Test</SubmitButton>
			</SubmitForm>
			<SubmitForm action="?/revoke">
				<input type="hidden" name="connectionId" value={connection.id} />
				<SubmitButton variant="ghost" size="sm">Revoke</SubmitButton>
			</SubmitForm>
		</div>
	{/if}

	{#if redirectFlow}
		<!-- `external`: the action redirects to the provider's own authorize URL, so the browser has to
		     leave the app. `use:enhance` would route that redirect through `goto`, which refuses
		     external URLs. -->
		<SubmitForm action="?/authorize" external>
			<input type="hidden" name="providerId" value={connection.providerId} />
			<input type="hidden" name="connectionId" value={connection.id} />
			<!-- Re-authorizing keeps the connection id, so product code holding it keeps working. -->
			<SubmitButton variant={active ? 'outline' : 'default'} size="sm">
				{active ? 'Re-authorize' : 'Reconnect'}
			</SubmitButton>
		</SubmitForm>
	{:else if fields.length > 0}
		<details class="rounded-lg border bg-muted/30">
			<summary class="cursor-pointer px-3 py-2 text-sm">
				{active ? 'Replace credentials' : 'Reconnect'}
			</summary>
			<SubmitForm action="?/reconnect" class="grid gap-3 border-t p-3">
				<input type="hidden" name="connectionId" value={connection.id} />
				{#each fields as field (field)}
					<div class="grid gap-1.5">
						<Label for="{connection.id}-{field}">{field}</Label>
						<Input
							id="{connection.id}-{field}"
							name="credential.{field}"
							type="password"
							autocomplete="off"
							required
						/>
					</div>
				{/each}
				<div>
					<SubmitButton size="sm">Save credentials</SubmitButton>
				</div>
			</SubmitForm>
		</details>
	{/if}
</div>
