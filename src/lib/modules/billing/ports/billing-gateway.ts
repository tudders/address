// What the application needs from *a* payment provider. Implemented by adapters/stripe.
// Swapping provider means writing a second adapter, not touching a use case.

import type { BillingEvent } from '../domain/billing-event';
import type { PlanId, ProductId } from '../domain/catalog';

export type CheckoutItem =
	| { readonly kind: 'plan'; readonly planId: PlanId }
	| { readonly kind: 'product'; readonly productId: ProductId };

export interface CheckoutRequest {
	readonly providerCustomerId: string;
	readonly item: CheckoutItem;
	readonly successUrl: string;
	readonly cancelUrl: string;
	/**
	 * Makes a retried checkout create one session, not two. A double-clicked upgrade button that
	 * opens two Stripe sessions can take two payments.
	 */
	readonly idempotencyKey: string;
}

export interface BillingGateway {
	/** The HTTP header this provider uses to carry its webhook signature. */
	readonly webhookSignatureHeader: string;

	/** Creates the provider-side customer, or returns the existing one. Must be idempotent. */
	createCustomer(input: { userId: string; email: string; name?: string }): Promise<string>;

	createCheckoutSession(request: CheckoutRequest): Promise<{ url: string }>;

	/** The provider's own billing management screen (change card, cancel, invoices). */
	createPortalSession(input: { providerCustomerId: string; returnUrl: string }): Promise<{
		url: string;
	}>;

	/**
	 * Verifies the signature of a raw webhook body and translates it into a domain event.
	 * Throws if the signature does not verify -- an unverified body is an attacker's body.
	 */
	verifyWebhook(payload: string, signature: string): Promise<BillingEvent>;
}
