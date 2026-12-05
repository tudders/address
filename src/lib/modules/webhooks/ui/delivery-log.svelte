<script lang="ts">
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { Inbox, Webhook } from '@lucide/svelte';
	import { sources } from '../domain/source';
	import type { WebhookDelivery } from '../domain/delivery';

	let {
		deliveries,
		bindingsAvailable
	}: {
		deliveries: readonly WebhookDelivery[];
		bindingsAvailable: boolean;
	} = $props();

	function displayJson(value: string): string {
		try {
			return JSON.stringify(JSON.parse(value), null, 2);
		} catch {
			return value;
		}
	}
</script>

<div class="space-y-8">
	<div>
		<h1 class="text-3xl font-semibold tracking-tight">Webhook deliveries</h1>
		<p class="mt-2 max-w-3xl text-muted-foreground">
			Every verified inbound webhook, recorded once in D1 no matter how many times the sender
			retries it. Send a signed test delivery with <code>bun run webhook:send</code>.
		</p>
	</div>

	{#if !bindingsAvailable}
		<p class="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm">
			Cloudflare platform bindings are unavailable. Run through Wrangler locally or open the
			deployed Worker.
		</p>
	{/if}

	<Card>
		<CardHeader class="flex-row items-center gap-3">
			<div class="rounded-lg bg-primary/10 p-2 text-primary"><Webhook class="size-5" /></div>
			<div>
				<CardTitle class="text-base">Recorded deliveries</CardTitle>
				<CardDescription>
					{deliveries.length} deliver{deliveries.length === 1 ? 'y' : 'ies'} · newest 50
				</CardDescription>
			</div>
		</CardHeader>
		<CardContent>
			{#if deliveries.length === 0}
				<div
					class="flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground"
				>
					<Inbox class="size-6" aria-hidden="true" />
					<p>
						No deliveries yet. Set <code>WEBHOOK_TEST_SECRET</code>, then run
						<code>bun run webhook:send</code> to sign and send one.
					</p>
				</div>
			{:else}
				<ul class="divide-y rounded-lg border">
					{#each deliveries as delivery (delivery.source + delivery.deliveryId)}
						<li class="space-y-3 p-4">
							<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
								<span class="text-sm font-medium">{delivery.eventType}</span>
								<span
									class="rounded-full border px-2 py-0.5 text-[10px] tracking-wide text-muted-foreground uppercase"
								>
									{sources[delivery.source].label}
								</span>
								<span class="text-xs text-muted-foreground">
									{delivery.receivedAt.toLocaleString()} · <code>{delivery.deliveryId}</code>
								</span>
							</div>
							<pre
								class="max-h-60 overflow-auto rounded-lg border bg-muted/50 p-4 text-xs whitespace-pre-wrap">{displayJson(
									delivery.payload
								)}</pre>
						</li>
					{/each}
				</ul>
			{/if}
		</CardContent>
	</Card>
</div>
