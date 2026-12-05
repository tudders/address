// The only server entry point for billing. Routes import this and nothing deeper.

import { applyBillingEvent } from './application/apply-billing-event';
import { WebhookVerificationError } from './domain/errors';
import { createBillingRepository } from './adapters/d1/billing-repository';
import { createStripeGateway, type StripeGatewayConfig } from './adapters/stripe/billing-gateway';
import { getBillingState } from './application/get-billing-state';
import { openBillingPortal } from './application/open-billing-portal';
import { planList, productList } from './domain/catalog';
import { spendCredits } from './application/spend-credits';
import { startCheckout } from './application/start-checkout';
import type { BillingDependencies } from './application/dependencies';
import type { BillingGateway } from './ports/billing-gateway';
import type { SpendCreditsInput } from './application/spend-credits';
import type { StartCheckoutInput } from './application/start-checkout';

export {
	BillingError,
	InsufficientCreditsError,
	MissingPriceError,
	NoCustomerError,
	WebhookVerificationError
} from './domain/errors';
export type { EntitlementState } from './domain/entitlement';
export type { CheckoutItem } from './ports/billing-gateway';

function stripeConfig(env: Env): StripeGatewayConfig {
	if (!env.STRIPE_SECRET_KEY) throw new Error('STRIPE_SECRET_KEY is required to take payments.');
	if (!env.STRIPE_WEBHOOK_SECRET) {
		throw new Error('STRIPE_WEBHOOK_SECRET is required to receive payment events.');
	}

	// The catalog names its price keys; this reads exactly those out of the environment. Adding a plan
	// therefore needs no change here -- which is the point of naming the key in the catalog.
	const source = env as unknown as Record<string, string | undefined>;
	const prices = Object.fromEntries(
		[...planList, ...productList].map((entry) => [entry.priceEnvKey, source[entry.priceEnvKey]])
	);

	return {
		secretKey: env.STRIPE_SECRET_KEY,
		webhookSecret: env.STRIPE_WEBHOOK_SECRET,
		prices
	};
}

export function createBilling(env: Env) {
	const repository = createBillingRepository(env.DB);
	let gateway: BillingGateway | undefined;

	// The gateway is built lazily and deliberately: reading billing state and checking entitlements
	// must work with no Stripe configuration at all, so the app (and the pricing page, and every
	// route guard) runs on a fresh clone before anyone has a Stripe account. Only the operations that
	// genuinely talk to Stripe -- checkout, portal, webhooks -- demand the keys.
	const deps: BillingDependencies = {
		repository,
		get gateway() {
			return (gateway ??= createStripeGateway(stripeConfig(env)));
		}
	};

	return {
		/** Redirects a user to Stripe Checkout for a plan or a one-off product. */
		startCheckout: (input: StartCheckoutInput) => startCheckout(deps, input),

		/** Everything the app needs to decide what a user may do. Requires no Stripe keys. */
		getBillingState: (userId: string) => getBillingState(deps, userId),

		spendCredits: (input: SpendCreditsInput) => spendCredits(deps, input),

		openBillingPortal: (input: { userId: string; returnUrl: string }) =>
			openBillingPortal(deps, input),

		/**
		 * Verifies a raw webhook request and applies it. Idempotent: a redelivered event is a no-op.
		 * The body is read here, untouched, because the provider signs the exact bytes it sent, and
		 * which header carries the signature is the gateway's knowledge — the route stays
		 * provider-agnostic.
		 */
		async handleWebhook(request: Request): Promise<void> {
			const signature = request.headers.get(deps.gateway.webhookSignatureHeader);
			if (!signature) throw new WebhookVerificationError('missing signature header');
			const event = await deps.gateway.verifyWebhook(await request.text(), signature);
			await applyBillingEvent(deps, event);
		}
	};
}

export type Billing = ReturnType<typeof createBilling>;
