<script lang="ts">
	import {
		Card,
		CardContent,
		CardDescription,
		CardFooter,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import { Check } from '@lucide/svelte';

	import { formatMoney } from '../domain/money';
	import { isSubscriptionActive } from '../domain/subscription';
	import { planList, productList } from '../domain/catalog';
	import type { EntitlementState } from '../domain/entitlement';

	// Everything rendered here comes from the domain catalog, so this page works before Stripe is
	// configured at all -- no API call, no price lookup, nothing to fail on a fresh clone.
	let { state }: { state: EntitlementState } = $props();

	let activePlanId = $derived(
		isSubscriptionActive(state.subscription) ? state.subscription?.planId : undefined
	);
</script>

<div class="space-y-10">
	<section class="space-y-4">
		<div>
			<h2 class="text-xl font-semibold tracking-tight">Plans</h2>
			<p class="text-sm text-muted-foreground">Billed monthly. Cancel whenever you like.</p>
		</div>

		<div class="grid gap-4 sm:grid-cols-2">
			{#each planList as plan (plan.id)}
				{@const current = plan.id === activePlanId}
				<Card class={current ? 'border-primary' : undefined}>
					<CardHeader>
						<CardTitle class="flex items-center justify-between">
							{plan.name}
							{#if current}
								<span class="text-xs font-medium text-primary">Current plan</span>
							{/if}
						</CardTitle>
						<CardDescription>{plan.description}</CardDescription>
					</CardHeader>

					<CardContent class="space-y-4">
						<p class="text-3xl font-semibold tracking-tight">
							{formatMoney(plan.price)}
							<span class="text-sm font-normal text-muted-foreground">/{plan.interval}</span>
						</p>
						<ul class="space-y-2 text-sm">
							{#each plan.grants as feature (feature)}
								<li class="flex items-center gap-2">
									<Check class="size-4 text-primary" aria-hidden="true" />
									{feature}
								</li>
							{/each}
						</ul>
					</CardContent>

					<CardFooter>
						<!-- `external`: the action redirects to Stripe Checkout, so the browser has to leave
						     the app. `use:enhance` would route that redirect through `goto`, which refuses
						     external URLs. -->
						<SubmitForm action="?/checkout" class="w-full" external>
							<input type="hidden" name="planId" value={plan.id} />
							<SubmitButton class="w-full" disabled={current}>
								{current ? 'Active' : `Choose ${plan.name}`}
							</SubmitButton>
						</SubmitForm>
					</CardFooter>
				</Card>
			{/each}
		</div>
	</section>

	<section class="space-y-4">
		<div>
			<h2 class="text-xl font-semibold tracking-tight">One-off</h2>
			<p class="text-sm text-muted-foreground">
				Buy once. Unlocks are permanent; credits are spent as you use them.
			</p>
		</div>

		<div class="grid gap-4 sm:grid-cols-3">
			{#each productList as product (product.id)}
				<Card>
					<CardHeader>
						<CardTitle>{product.name}</CardTitle>
						<CardDescription>{product.description}</CardDescription>
					</CardHeader>

					<CardContent>
						<p class="text-2xl font-semibold tracking-tight">{formatMoney(product.price)}</p>
						{#if product.kind === 'credits'}
							<p class="mt-2 text-sm text-muted-foreground">
								{product.credits.toLocaleString()} credits
							</p>
						{/if}
					</CardContent>

					<CardFooter>
						<SubmitForm action="?/checkout" class="w-full" external>
							<input type="hidden" name="productId" value={product.id} />
							<SubmitButton variant="outline" class="w-full">Buy</SubmitButton>
						</SubmitForm>
					</CardFooter>
				</Card>
			{/each}
		</div>
	</section>
</div>
