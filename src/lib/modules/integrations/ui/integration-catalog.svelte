<script lang="ts">
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';
	import { ChevronDown, CircleAlert, Plug, Search } from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import ConnectionCard from './connection-card.svelte';
	import ProviderCard from './provider-card.svelte';
	import { catalogOperations } from '../domain/operation-catalog';
	import type { ConnectionSummary } from '../domain/connection';
	import type { IntegrationManifest } from '../domain/integration-manifest';

	let {
		providers,
		connections,
		storageReady = true,
		message = null,
		messageFailed = false
	}: {
		providers: readonly IntegrationManifest[];
		connections: readonly ConnectionSummary[];
		storageReady?: boolean;
		/** Result of the last connect, authorize, test, reconnect, or revoke. */
		message?: string | null;
		/** Whether that result was a failure, so it reads as one rather than as confirmation. */
		messageFailed?: boolean;
	} = $props();

	let newOpen = $state(true);
	let existingOpen = $state(true);
	let newQuery = $state('');
	let existingQuery = $state('');

	const operations = $derived(catalogOperations(providers));
	const manifestsById = $derived(new Map(providers.map((provider) => [provider.id, provider])));

	function matches(query: string, fields: readonly (string | undefined)[]): boolean {
		const needle = query.trim().toLowerCase();
		if (!needle) return true;
		return fields.some((field) => field?.toLowerCase().includes(needle));
	}

	// A provider matches on anything an operator would plausibly type: its name, its slug, a
	// capability it implements, or an operation it exposes.
	const matchedProviders = $derived(
		providers.filter((provider) =>
			matches(newQuery, [
				provider.displayName,
				provider.id,
				...provider.capabilities,
				...provider.operations.flatMap((operation) => [operation.id, operation.summary])
			])
		)
	);

	const matchedConnections = $derived(
		connections.filter((connection) =>
			matches(existingQuery, [
				connection.displayName,
				connection.providerId,
				manifestsById.get(connection.providerId)?.displayName,
				connection.status
			])
		)
	);

	function connectedCount(providerId: string): number {
		return connections.filter(
			(connection) => connection.providerId === providerId && connection.status !== 'revoked'
		).length;
	}
</script>

{#snippet section(
	id: string,
	title: string,
	description: string,
	open: boolean,
	toggle: () => void,
	query: string,
	setQuery: (value: string) => void,
	searchLabel: string,
	body: Snippet
)}
	<section class="rounded-xl border bg-background">
		<div class="flex flex-wrap items-center gap-3 p-4">
			<button
				type="button"
				class="flex min-w-0 flex-1 items-center gap-3 text-left"
				aria-expanded={open}
				aria-controls={id}
				onclick={toggle}
			>
				<ChevronDown
					class="size-4 shrink-0 text-muted-foreground transition-transform {open
						? ''
						: '-rotate-90'}"
					aria-hidden="true"
				/>
				<span class="min-w-0">
					<span class="block text-sm font-semibold">{title}</span>
					<span class="block text-xs text-muted-foreground">{description}</span>
				</span>
			</button>
			{#if open}
				<div class="relative w-full sm:w-64">
					<Search
						class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
						aria-hidden="true"
					/>
					<Input
						value={query}
						oninput={(event) => setQuery(event.currentTarget.value)}
						class="pl-9"
						type="search"
						placeholder="Search"
						aria-label={searchLabel}
					/>
				</div>
			{/if}
		</div>
		{#if open}
			<div {id} class="space-y-4 border-t p-4">{@render body()}</div>
		{/if}
	</section>
{/snippet}

{#snippet newConnections()}
	{#if providers.length === 0}
		<div
			class="flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground"
		>
			<Plug class="size-6" aria-hidden="true" />
			<p>
				No providers registered yet. Run <code>bun run integration:new &lt;provider-id&gt;</code> and
				commit the regenerated registry.
			</p>
		</div>
	{:else if matchedProviders.length === 0}
		<p class="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
			No provider matches “{newQuery}”.
		</p>
	{:else}
		<div class="grid items-start gap-4 md:grid-cols-2 xl:grid-cols-3">
			{#each matchedProviders as provider (provider.id)}
				<ProviderCard
					{provider}
					connectedCount={connectedCount(provider.id)}
					disabled={!storageReady}
				/>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet existingConnections()}
	{#if connections.length === 0}
		<div
			class="flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground"
		>
			<Plug class="size-6" aria-hidden="true" />
			<p>No connections yet. Connect a provider below and it appears here.</p>
		</div>
	{:else if matchedConnections.length === 0}
		<p class="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
			No connection matches “{existingQuery}”.
		</p>
	{:else}
		<div class="grid gap-4 lg:grid-cols-2">
			{#each matchedConnections as connection (connection.id)}
				<ConnectionCard {connection} provider={manifestsById.get(connection.providerId)} />
			{/each}
		</div>
	{/if}
{/snippet}

<div class="space-y-8">
	<div>
		<h1 class="text-3xl font-semibold tracking-tight">Integrations</h1>
		<p class="mt-2 max-w-3xl text-muted-foreground">
			Providers this workspace can connect to, and the connections it already holds. Each provider
			is an adapter plug-in declaring a versioned manifest: the capabilities it implements, the
			operations it exposes, and how it authenticates. Add another with
			<code>bun run integration:new &lt;provider-id&gt;</code>.
		</p>
	</div>

	{#if message}
		<p
			class="flex items-start gap-2 rounded-lg border px-4 py-3 text-sm {messageFailed
				? 'border-destructive/40 bg-destructive/5'
				: ''}"
			role={messageFailed ? 'alert' : 'status'}
		>
			{#if messageFailed}
				<CircleAlert class="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
			{/if}
			{message}
		</p>
	{/if}

	{#if !storageReady}
		<p class="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm">
			Cloudflare platform bindings are unavailable, so connections cannot be read or stored. Run
			through Wrangler locally or open the deployed Worker.
		</p>
	{/if}

	<div class="grid gap-4 sm:grid-cols-3">
		<Card>
			<CardHeader>
				<CardTitle>Connections</CardTitle>
				<CardDescription>Configured accounts this workspace owns.</CardDescription>
			</CardHeader>
			<CardContent>
				<p class="text-3xl font-semibold tracking-tight">{connections.length}</p>
			</CardContent>
		</Card>
		<Card>
			<CardHeader>
				<CardTitle>Available providers</CardTitle>
				<CardDescription>Registered in the generated manifest registry.</CardDescription>
			</CardHeader>
			<CardContent>
				<p class="text-3xl font-semibold tracking-tight">{providers.length}</p>
			</CardContent>
		</Card>
		<Card>
			<CardHeader>
				<CardTitle>Typed operations</CardTitle>
				<CardDescription>Actions callable through a connection.</CardDescription>
			</CardHeader>
			<CardContent>
				<p class="text-3xl font-semibold tracking-tight">{operations.length}</p>
			</CardContent>
		</Card>
	</div>

	{@render section(
		'integrations-existing',
		'Existing connections',
		connections.length === 1 ? '1 connection' : `${connections.length} connections`,
		existingOpen,
		() => (existingOpen = !existingOpen),
		existingQuery,
		(value) => (existingQuery = value),
		'Search existing connections',
		existingConnections
	)}

	{@render section(
		'integrations-new',
		'New connections',
		`${providers.length} provider${providers.length === 1 ? '' : 's'} available to connect`,
		newOpen,
		() => (newOpen = !newOpen),
		newQuery,
		(value) => (newQuery = value),
		'Search available providers',
		newConnections
	)}
</div>
