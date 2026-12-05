import { ensureCustomer, type BillingUser } from './ensure-customer';
import type { BillingDependencies } from './dependencies';
import type { CheckoutItem } from '../ports/billing-gateway';

export interface StartCheckoutInput {
	readonly user: BillingUser;
	readonly item: CheckoutItem;
	readonly successUrl: string;
	readonly cancelUrl: string;
}

/** Collapses rapid repeat clicks onto one provider session while still allowing a genuine retry later. */
const IDEMPOTENCY_WINDOW_MS = 5 * 60 * 1000;

function idempotencyKey(customerId: string, item: CheckoutItem, now: Date): string {
	const target = item.kind === 'plan' ? item.planId : item.productId;
	const window = Math.floor(now.getTime() / IDEMPOTENCY_WINDOW_MS);
	return `checkout:${customerId}:${item.kind}:${target}:${window}`;
}

/**
 * Starts checkout for a plan or a one-off product and returns the URL to redirect to.
 *
 * Subscriptions and one-off products deliberately share this one path: the only thing that differs
 * is the price the adapter resolves and the mode it asks the provider for. Nothing is granted here
 * -- entitlements are only ever written when the provider confirms payment via webhook, because a
 * user who reaches the success URL has not necessarily paid.
 */
export async function startCheckout(
	deps: BillingDependencies,
	input: StartCheckoutInput,
	now: Date = new Date()
): Promise<{ url: string }> {
	const customer = await ensureCustomer(deps, input.user);

	return deps.gateway.createCheckoutSession({
		providerCustomerId: customer.providerCustomerId,
		item: input.item,
		successUrl: input.successUrl,
		cancelUrl: input.cancelUrl,
		idempotencyKey: idempotencyKey(customer.id, input.item, now)
	});
}
