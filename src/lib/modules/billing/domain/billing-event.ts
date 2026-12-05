// The domain shape of "something happened at the payment provider". Stripe's event taxonomy is wide
// and vendor-specific; this is the narrow slice the application actually reacts to. The Stripe
// adapter translates into these, so no Stripe event name ever reaches an application use case.

import type { PlanId, ProductId } from './catalog';
import type { SubscriptionStatus } from './subscription';

interface BillingEventBase {
	/** The provider's event id. Carried so the application can reject a redelivered event. */
	readonly id: string;
	readonly providerCustomerId: string;
}

export interface SubscriptionChangedEvent extends BillingEventBase {
	readonly type: 'subscription.changed';
	readonly providerSubscriptionId: string;
	readonly planId: PlanId;
	readonly status: SubscriptionStatus;
	readonly currentPeriodEnd: Date;
	readonly cancelAtPeriodEnd: boolean;
}

export interface PurchaseCompletedEvent extends BillingEventBase {
	readonly type: 'purchase.completed';
	readonly productId: ProductId;
	readonly providerPaymentId: string;
	readonly amount: number;
	readonly currency: string;
}

export interface PurchaseRefundedEvent extends BillingEventBase {
	readonly type: 'purchase.refunded';
	readonly providerPaymentId: string;
}

/** An event we received, verified, and deliberately do nothing with. */
export interface IgnoredEvent {
	readonly type: 'ignored';
	readonly id: string;
}

export type BillingEvent =
	SubscriptionChangedEvent | PurchaseCompletedEvent | PurchaseRefundedEvent | IgnoredEvent;
