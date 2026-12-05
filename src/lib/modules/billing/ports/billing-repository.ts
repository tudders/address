// The persistence the application needs. Implemented by adapters/d1.

import type { CreditEntry } from '../domain/credits';
import type { EntitlementState } from '../domain/entitlement';
import type { ProductId } from '../domain/catalog';
import type { Subscription } from '../domain/subscription';

export interface Customer {
	readonly id: string;
	readonly userId: string;
	readonly providerCustomerId: string;
}

export interface BillingRepository {
	findCustomerByUserId(userId: string): Promise<Customer | null>;

	findCustomerByProviderId(providerCustomerId: string): Promise<Customer | null>;

	createCustomer(input: { userId: string; providerCustomerId: string }): Promise<Customer>;

	/** The single read that powers every access check. One query set, folded in the domain. */
	loadEntitlementState(customerId: string): Promise<EntitlementState>;

	upsertSubscription(input: {
		customerId: string;
		providerSubscriptionId: string;
		subscription: Subscription;
	}): Promise<void>;

	recordPurchase(input: {
		customerId: string;
		productId: ProductId;
		providerPaymentId: string;
		amount: number;
		currency: string;
	}): Promise<void>;

	markPurchaseRefunded(providerPaymentId: string): Promise<void>;

	appendCreditEntry(input: { customerId: string; entry: CreditEntry }): Promise<void>;

	listCreditEntries(customerId: string): Promise<readonly CreditEntry[]>;

	/**
	 * Claims a provider event id for processing.
	 * Returns false if it was already claimed, which is the whole idempotency guarantee: providers
	 * redeliver, and a replayed `purchase.completed` must not grant credits twice. Must be atomic.
	 */
	claimEvent(input: { eventId: string; type: string }): Promise<boolean>;

	/**
	 * Releases a claim so the provider's retry can process the event again.
	 * Called when applying a claimed event fails part-way: without this, a transient database error
	 * would leave the event marked "handled" and the payment silently unfulfilled.
	 */
	releaseEvent(eventId: string): Promise<void>;
}
