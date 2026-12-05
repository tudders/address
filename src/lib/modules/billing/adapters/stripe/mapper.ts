// Translates Stripe's vocabulary into the billing domain's. Stripe types must not escape this file:
// everything it returns is a plain domain value, which is what lets application code stay ignorant
// of the provider.

import type Stripe from 'stripe';

import { isPlanId, isProductId } from '../../domain/catalog';
import type { BillingEvent } from '../../domain/billing-event';
import type { SubscriptionStatus } from '../../domain/subscription';

/**
 * Stripe has more statuses than the domain needs, so several collapse.
 * `unpaid` folds into `past_due` (still dunning) and `incomplete_expired`/`paused` into `canceled`
 * (no longer entitled). The domain only cares whether access continues.
 */
const statusMap: Readonly<Record<Stripe.Subscription.Status, SubscriptionStatus>> = {
	trialing: 'trialing',
	active: 'active',
	past_due: 'past_due',
	unpaid: 'past_due',
	canceled: 'canceled',
	incomplete: 'incomplete',
	incomplete_expired: 'canceled',
	paused: 'canceled'
};

function customerId(
	value: string | Stripe.Customer | Stripe.DeletedCustomer | null
): string | undefined {
	if (!value) return undefined;
	return typeof value === 'string' ? value : value.id;
}

function referenceId(value: string | { id: string } | null): string | undefined {
	if (!value) return undefined;
	return typeof value === 'string' ? value : value.id;
}

/**
 * Stripe moved `current_period_end` from the subscription onto its items in the 2025 API versions.
 * Read the item first and fall back, so this keeps working across an API version bump either way.
 */
function currentPeriodEnd(subscription: Stripe.Subscription): Date {
	const seconds =
		subscription.items.data[0]?.current_period_end ??
		(subscription as unknown as { current_period_end?: number }).current_period_end;

	if (!seconds) {
		throw new Error(`Stripe subscription ${subscription.id} has no current period end.`);
	}
	return new Date(seconds * 1000);
}

/**
 * Anything unrecognised becomes `ignored` -- Stripe sends dozens of event types and a starter should
 * not 500 on `invoice.created`. But an event we *should* understand and cannot attribute (a paid
 * checkout with no product in its metadata) throws: a payment we cannot map to an entitlement is an
 * incident, and a loud failure in the Stripe dashboard beats a silent unfulfilled order.
 */
export function toBillingEvent(event: Stripe.Event): BillingEvent {
	switch (event.type) {
		case 'customer.subscription.created':
		case 'customer.subscription.updated':
		case 'customer.subscription.deleted': {
			const subscription = event.data.object;
			const provider = customerId(subscription.customer);
			const planId = subscription.metadata?.planId;

			if (!provider) throw new Error(`Stripe subscription ${subscription.id} has no customer.`);
			if (!planId || !isPlanId(planId)) {
				throw new Error(
					`Stripe subscription ${subscription.id} has no known planId in metadata (got "${planId}").`
				);
			}

			return {
				type: 'subscription.changed',
				id: event.id,
				providerCustomerId: provider,
				providerSubscriptionId: subscription.id,
				planId,
				// A deleted subscription can still report `active`; the event type is the truth here.
				status:
					event.type === 'customer.subscription.deleted'
						? 'canceled'
						: statusMap[subscription.status],
				currentPeriodEnd: currentPeriodEnd(subscription),
				cancelAtPeriodEnd: subscription.cancel_at_period_end ?? false
			};
		}

		case 'checkout.session.completed': {
			const session = event.data.object;

			// Subscription checkouts are picked up from `customer.subscription.*` instead, which carry
			// the period and status this event does not.
			if (session.mode !== 'payment') return { type: 'ignored', id: event.id };

			const provider = customerId(session.customer);
			const productId = session.metadata?.productId;
			const paymentId = referenceId(session.payment_intent);

			if (!provider) throw new Error(`Stripe checkout session ${session.id} has no customer.`);
			if (!productId || !isProductId(productId)) {
				throw new Error(
					`Stripe checkout session ${session.id} has no known productId in metadata (got "${productId}").`
				);
			}
			if (!paymentId) {
				throw new Error(`Stripe checkout session ${session.id} has no payment intent.`);
			}

			return {
				type: 'purchase.completed',
				id: event.id,
				providerCustomerId: provider,
				productId,
				providerPaymentId: paymentId,
				amount: session.amount_total ?? 0,
				currency: session.currency ?? 'gbp'
			};
		}

		case 'charge.refunded': {
			const charge = event.data.object;
			const provider = customerId(charge.customer);
			const paymentId = referenceId(charge.payment_intent);

			if (!provider || !paymentId) return { type: 'ignored', id: event.id };

			return {
				type: 'purchase.refunded',
				id: event.id,
				providerCustomerId: provider,
				providerPaymentId: paymentId
			};
		}

		default:
			return { type: 'ignored', id: event.id };
	}
}
