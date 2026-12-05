<script lang="ts">
	import { BillingSummary, PricingTable } from '$lib/modules/billing/client';
	import { page } from '$app/state';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let checkout = $derived(page.url.searchParams.get('checkout'));
</script>

<svelte:head><title>Billing settings</title></svelte:head>

<div class="space-y-8">
	<p class="max-w-2xl text-sm text-muted-foreground">
		Subscriptions, one-off unlocks, and credits. Entitlements are granted only when Stripe confirms
		payment.
	</p>

	{#if checkout === 'success'}
		<p class="rounded-lg border border-primary/40 bg-primary/5 px-4 py-3 text-sm">
			Payment received. Entitlements appear here once Stripe confirms the charge by webhook, which
			is usually immediate.
		</p>
	{:else if checkout === 'cancelled'}
		<p class="rounded-lg border bg-muted/50 px-4 py-3 text-sm text-muted-foreground">
			Checkout cancelled. Nothing was charged.
		</p>
	{/if}

	{#if form?.message}
		<p class="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm">
			{form.message}
		</p>
	{/if}

	<BillingSummary state={data.state} />
	<PricingTable state={data.state} />
</div>
