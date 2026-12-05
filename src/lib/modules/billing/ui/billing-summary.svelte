<script lang="ts">
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';

	import { isSubscriptionActive } from '../domain/subscription';
	import { plans } from '../domain/catalog';
	import type { EntitlementState } from '../domain/entitlement';

	let { state }: { state: EntitlementState } = $props();

	let subscription = $derived(state.subscription);
	let active = $derived(isSubscriptionActive(subscription));

	const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });
</script>

<div class="grid gap-4 sm:grid-cols-2">
	<Card>
		<CardHeader>
			<CardTitle>Subscription</CardTitle>
			<CardDescription>
				{#if subscription && active}
					{plans[subscription.planId].name} &mdash; {subscription.cancelAtPeriodEnd
						? 'ends'
						: 'renews'}
					{dateFormat.format(subscription.currentPeriodEnd)}
				{:else}
					No active subscription.
				{/if}
			</CardDescription>
		</CardHeader>

		{#if subscription}
			<CardContent>
				<!-- `external`: the action redirects to Stripe's hosted portal, so the browser has to
				     leave the app. `use:enhance` would route that redirect through `goto`, which refuses
				     external URLs. -->
				<SubmitForm action="?/portal" external>
					<SubmitButton variant="outline">Manage billing</SubmitButton>
				</SubmitForm>
			</CardContent>
		{/if}
	</Card>

	<Card>
		<CardHeader>
			<CardTitle>Credits</CardTitle>
			<CardDescription>Spent as you use metered features.</CardDescription>
		</CardHeader>
		<CardContent>
			<p class="text-3xl font-semibold tracking-tight">
				{state.creditBalance.toLocaleString()}
			</p>
		</CardContent>
	</Card>
</div>
