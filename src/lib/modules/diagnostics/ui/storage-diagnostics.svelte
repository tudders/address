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
	import { Database, HardDrive, KeyRound, Plus, Search, Trash2 } from '@lucide/svelte';
	import type { StorageInventory } from '../application/list-storage-inventory';
	import { storageProbeLimits, type StorageProbe } from '../domain/storage-probe';

	interface InspectedProbe {
		probe: StorageProbe;
		r2Value: string | null;
		kvValue: string | null;
	}

	interface DiagnosticForm {
		message?: string;
		success?: string;
		inspected?: InspectedProbe;
	}

	let {
		inventory,
		bindingsAvailable,
		form
	}: {
		inventory: StorageInventory;
		bindingsAvailable: boolean;
		form?: DiagnosticForm | null;
	} = $props();
	const probes = $derived(inventory.d1);

	function d1Contents(probe: StorageProbe): string {
		return JSON.stringify(
			{
				id: probe.id,
				ownerId: probe.ownerId,
				label: probe.label,
				objectKey: probe.objectKey,
				kvKey: probe.kvKey,
				createdAt: probe.createdAt.toISOString()
			},
			null,
			2
		);
	}

	function displayJson(value: string): string {
		try {
			return JSON.stringify(JSON.parse(value), null, 2);
		} catch {
			return value;
		}
	}

	function formatBytes(bytes: number): string {
		if (bytes < 1_000) return `${bytes} B`;
		if (bytes < 1_000_000) return `${(bytes / 1_000).toFixed(1)} KB`;
		return `${(bytes / 1_000_000).toFixed(1)} MB`;
	}
</script>

<div class="space-y-8">
	<div>
		<h1 class="text-3xl font-semibold tracking-tight">Storage diagnostics</h1>
		<p class="mt-2 max-w-3xl text-muted-foreground">
			Create one probe across D1, R2, and KV, fetch the contents back, then delete it. Use this page
			after a deploy to confirm all three bindings and the complete server-side vertical slice.
		</p>
	</div>

	<div class="grid gap-4 sm:grid-cols-3">
		<Card>
			<CardHeader class="flex-row items-center gap-3">
				<div class="rounded-lg bg-primary/10 p-2 text-primary"><Database class="size-5" /></div>
				<div>
					<CardTitle class="text-base">D1 metadata</CardTitle>
					<CardDescription
						>{probes.length} probe{probes.length === 1 ? '' : 's'} fetched</CardDescription
					>
				</div>
			</CardHeader>
		</Card>
		<Card>
			<CardHeader class="flex-row items-center gap-3">
				<div class="rounded-lg bg-primary/10 p-2 text-primary"><HardDrive class="size-5" /></div>
				<div>
					<CardTitle class="text-base">R2 objects</CardTitle>
					<CardDescription
						>{inventory.r2.length} object{inventory.r2.length === 1 ? '' : 's'} listed</CardDescription
					>
				</div>
			</CardHeader>
		</Card>
		<Card>
			<CardHeader class="flex-row items-center gap-3">
				<div class="rounded-lg bg-primary/10 p-2 text-primary"><KeyRound class="size-5" /></div>
				<div>
					<CardTitle class="text-base">KV values</CardTitle>
					<CardDescription
						>{inventory.kv.length} key{inventory.kv.length === 1 ? '' : 's'} listed</CardDescription
					>
				</div>
			</CardHeader>
		</Card>
	</div>

	{#if !bindingsAvailable}
		<p class="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm">
			Cloudflare platform bindings are unavailable. Run through Wrangler locally or open the
			deployed Worker.
		</p>
	{/if}

	{#if form?.message}
		<p
			class="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm"
			aria-live="polite"
		>
			{form.message}
		</p>
	{:else if form?.success}
		<p
			class="rounded-lg border border-primary/40 bg-primary/5 px-4 py-3 text-sm"
			aria-live="polite"
		>
			{form.success}
		</p>
	{/if}

	{#if form?.inspected}
		<Card>
			<CardHeader>
				<CardTitle class="text-base">Round-trip result: {form.inspected.probe.label}</CardTitle>
				<CardDescription>Actual values returned by each Cloudflare storage binding.</CardDescription
				>
			</CardHeader>
			<CardContent class="grid gap-4 lg:grid-cols-3">
				<div class="min-w-0 space-y-2">
					<p class="text-sm font-medium">D1 row</p>
					<pre
						class="max-h-80 overflow-auto rounded-lg border bg-muted/50 p-4 text-xs whitespace-pre-wrap">{d1Contents(
							form.inspected.probe
						)}</pre>
				</div>
				<div class="min-w-0 space-y-2">
					<p class="text-sm font-medium">R2 object</p>
					{#if form.inspected.r2Value === null}
						<p class="rounded-lg border border-destructive/40 p-4 text-sm text-destructive">
							Missing
						</p>
					{:else}
						<pre
							class="max-h-80 overflow-auto rounded-lg border bg-muted/50 p-4 text-xs whitespace-pre-wrap">{form
								.inspected.r2Value}</pre>
					{/if}
				</div>
				<div class="min-w-0 space-y-2">
					<p class="text-sm font-medium">KV value</p>
					{#if form.inspected.kvValue === null}
						<p class="rounded-lg border border-destructive/40 p-4 text-sm text-destructive">
							Missing
						</p>
					{:else}
						<pre
							class="max-h-80 overflow-auto rounded-lg border bg-muted/50 p-4 text-xs whitespace-pre-wrap">{displayJson(
								form.inspected.kvValue
							)}</pre>
					{/if}
				</div>
			</CardContent>
		</Card>
	{/if}

	<div class="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(20rem,3fr)]">
		<Card>
			<CardHeader>
				<CardTitle>New probe</CardTitle>
				<CardDescription>Writes R2 and KV values, then records their keys in D1.</CardDescription>
			</CardHeader>
			<CardContent>
				<SubmitForm action="?/create" class="space-y-4">
					<div class="space-y-2">
						<Label for="probe-label">Label</Label>
						<Input
							id="probe-label"
							name="label"
							maxlength={storageProbeLimits.label}
							placeholder="Production smoke test"
							required
						/>
					</div>
					<div class="space-y-2">
						<Label for="probe-payload">R2 payload</Label>
						<textarea
							id="probe-payload"
							name="payload"
							maxlength={storageProbeLimits.payload}
							rows="6"
							class="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
							placeholder="A small text payload to round-trip through R2"
							required></textarea>
					</div>
					<SubmitButton disabled={!bindingsAvailable}>
						<Plus class="size-4" aria-hidden="true" />Create in D1 + R2 + KV
					</SubmitButton>
				</SubmitForm>
			</CardContent>
		</Card>

		<Card>
			<CardHeader>
				<CardTitle>D1 rows</CardTitle>
				<CardDescription>Newest 50 owner-scoped rows, listed directly from D1.</CardDescription>
			</CardHeader>
			<CardContent>
				{#if probes.length === 0}
					<div
						class="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground"
					>
						No probes yet. Create one to test all three storage bindings.
					</div>
				{:else}
					<ul class="divide-y rounded-lg border">
						{#each probes as probe (probe.id)}
							<li class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
								<div class="min-w-0 flex-1">
									<p class="truncate text-sm font-medium">{probe.label}</p>
									<p class="mt-1 text-xs text-muted-foreground">
										{probe.createdAt.toLocaleString()} · <code>{probe.id}</code>
									</p>
								</div>
								<div class="flex gap-2">
									<SubmitForm action="?/inspect">
										<input type="hidden" name="id" value={probe.id} />
										<SubmitButton variant="outline" size="sm">
											<Search class="size-4" aria-hidden="true" />Fetch
										</SubmitButton>
									</SubmitForm>
									<SubmitForm action="?/delete">
										<input type="hidden" name="id" value={probe.id} />
										<SubmitButton variant="destructive" size="sm">
											<Trash2 class="size-4" aria-hidden="true" />Delete
										</SubmitButton>
									</SubmitForm>
								</div>
							</li>
						{/each}
					</ul>
				{/if}
			</CardContent>
		</Card>
	</div>

	<div class="grid gap-6 lg:grid-cols-2">
		<Card>
			<CardHeader>
				<CardTitle>R2 object list</CardTitle>
				<CardDescription>First 50 objects under your diagnostics prefix.</CardDescription>
			</CardHeader>
			<CardContent>
				{#if inventory.r2.length === 0}
					<div
						class="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground"
					>
						No R2 objects found.
					</div>
				{:else}
					<ul class="divide-y rounded-lg border">
						{#each inventory.r2 as object (object.key)}
							<li class="min-w-0 p-4">
								<code class="block overflow-x-auto text-xs">{object.key}</code>
								<p class="mt-2 text-xs text-muted-foreground">
									{formatBytes(object.size)} · {object.uploaded.toISOString()}
								</p>
							</li>
						{/each}
					</ul>
				{/if}
			</CardContent>
		</Card>

		<Card>
			<CardHeader>
				<CardTitle>KV key list</CardTitle>
				<CardDescription>First 50 keys under your diagnostics prefix.</CardDescription>
			</CardHeader>
			<CardContent>
				{#if inventory.kv.length === 0}
					<div
						class="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground"
					>
						No KV keys found.
					</div>
				{:else}
					<ul class="divide-y rounded-lg border">
						{#each inventory.kv as key (key.name)}
							<li class="min-w-0 p-4">
								<code class="block overflow-x-auto text-xs">{key.name}</code>
								<p class="mt-2 text-xs text-muted-foreground">
									{key.expiration
										? `Expires ${new Date(key.expiration * 1_000).toISOString()}`
										: 'No expiration'}
								</p>
							</li>
						{/each}
					</ul>
				{/if}
			</CardContent>
		</Card>
	</div>
</div>
