import { grant } from '../domain/credits';
import { products } from '../domain/catalog';
import { NoCustomerError } from '../domain/errors';
import type { BillingDependencies } from './dependencies';
import type { BillingEvent } from '../domain/billing-event';

/**
 * Applies a verified provider event. This is the ONLY place entitlements are granted.
 *
 * Providers guarantee at-least-once delivery, not exactly-once: the same event will arrive twice
 * after a timeout or a retry, and out of order after an outage. So the event id is claimed first,
 * and a redelivery of an already-claimed event is a no-op. If application then fails part-way, the
 * claim is released so the provider's next retry gets a real second attempt rather than being
 * swallowed as a duplicate.
 */
export async function applyBillingEvent(
	deps: BillingDependencies,
	event: BillingEvent
): Promise<void> {
	if (event.type === 'ignored') return;

	const claimed = await deps.repository.claimEvent({ eventId: event.id, type: event.type });
	if (!claimed) return;

	try {
		const customer = await deps.repository.findCustomerByProviderId(event.providerCustomerId);
		if (!customer) throw new NoCustomerError();

		switch (event.type) {
			case 'subscription.changed': {
				await deps.repository.upsertSubscription({
					customerId: customer.id,
					providerSubscriptionId: event.providerSubscriptionId,
					subscription: {
						planId: event.planId,
						status: event.status,
						currentPeriodEnd: event.currentPeriodEnd,
						cancelAtPeriodEnd: event.cancelAtPeriodEnd
					}
				});
				break;
			}

			case 'purchase.completed': {
				await deps.repository.recordPurchase({
					customerId: customer.id,
					productId: event.productId,
					providerPaymentId: event.providerPaymentId,
					amount: event.amount,
					currency: event.currency
				});

				const product = products[event.productId];
				if (product.kind === 'credits') {
					await deps.repository.appendCreditEntry({
						customerId: customer.id,
						entry: grant(product.credits, `purchase:${product.id}`)
					});
				}
				break;
			}

			case 'purchase.refunded': {
				await deps.repository.markPurchaseRefunded(event.providerPaymentId);
				break;
			}
		}
	} catch (error) {
		await deps.repository.releaseEvent(event.id);
		throw error;
	}
}
