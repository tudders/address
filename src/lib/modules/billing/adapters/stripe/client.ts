import Stripe from 'stripe';

/**
 * The only place the Stripe SDK is constructed.
 *
 * Workers have no Node http stack and no Node crypto, so the SDK must be told to use `fetch` and
 * SubtleCrypto explicitly. Without these two options the SDK imports cleanly, type-checks, and then
 * fails at runtime on the first call -- which is why they are set here once rather than per call.
 */
export function createStripeClient(secretKey: string): Stripe {
	return new Stripe(secretKey, {
		httpClient: Stripe.createFetchHttpClient()
	});
}

/** Webhook signatures must be verified with SubtleCrypto on Workers; Node's crypto is unavailable. */
export const webhookCryptoProvider = Stripe.createSubtleCryptoProvider();
