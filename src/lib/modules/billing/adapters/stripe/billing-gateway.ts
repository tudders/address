import { createStripeClient, webhookCryptoProvider } from './client';
import { MissingPriceError, WebhookVerificationError } from '../../domain/errors';
import { plans, products } from '../../domain/catalog';
import { toBillingEvent } from './mapper';
import type { BillingGateway, CheckoutItem } from '../../ports/billing-gateway';

export interface StripeGatewayConfig {
	readonly secretKey: string;
	readonly webhookSecret: string;
	/** Stripe price ids keyed by the `priceEnvKey` each catalog entry declares. */
	readonly prices: Readonly<Record<string, string | undefined>>;
}

type CheckoutMode = 'subscription' | 'payment';

export function createStripeGateway(config: StripeGatewayConfig): BillingGateway {
	const stripe = createStripeClient(config.secretKey);

	/**
	 * The one place a domain id becomes a Stripe price id. A plan bills recurringly, a product bills
	 * once; that single difference is all `mode` encodes, which is why both flow through one path.
	 */
	function resolve(item: CheckoutItem): {
		priceId: string;
		mode: CheckoutMode;
		metadata: Record<string, string>;
	} {
		if (item.kind === 'plan') {
			const plan = plans[item.planId];
			const priceId = config.prices[plan.priceEnvKey];
			if (!priceId) throw new MissingPriceError(plan.priceEnvKey);
			return { priceId, mode: 'subscription', metadata: { planId: plan.id } };
		}

		const product = products[item.productId];
		const priceId = config.prices[product.priceEnvKey];
		if (!priceId) throw new MissingPriceError(product.priceEnvKey);
		return { priceId, mode: 'payment', metadata: { productId: product.id } };
	}

	return {
		webhookSignatureHeader: 'stripe-signature',

		async createCustomer({ userId, email, name }) {
			const customer = await stripe.customers.create(
				{ email, name, metadata: { userId } },
				// Keyed on the user so a retry cannot leave one user with two Stripe customers, which
				// would split their payment history in half.
				{ idempotencyKey: `customer:${userId}` }
			);
			return customer.id;
		},

		async createCheckoutSession(request) {
			const { priceId, mode, metadata } = resolve(request.item);

			const session = await stripe.checkout.sessions.create(
				{
					customer: request.providerCustomerId,
					mode,
					line_items: [{ price: priceId, quantity: 1 }],
					success_url: request.successUrl,
					cancel_url: request.cancelUrl,
					metadata,
					// The subscription needs its own copy: `customer.subscription.*` webhooks carry the
					// subscription's metadata, not the checkout session's, and that is where the mapper
					// reads planId from.
					...(mode === 'subscription' ? { subscription_data: { metadata } } : {})
				},
				{ idempotencyKey: request.idempotencyKey }
			);

			if (!session.url) throw new Error(`Stripe checkout session ${session.id} has no URL.`);
			return { url: session.url };
		},

		async createPortalSession({ providerCustomerId, returnUrl }) {
			const session = await stripe.billingPortal.sessions.create({
				customer: providerCustomerId,
				return_url: returnUrl
			});
			return { url: session.url };
		},

		async verifyWebhook(payload, signature) {
			let event;
			try {
				// The raw body must be passed exactly as received -- parsing and re-stringifying the JSON
				// changes the bytes and the signature will not verify.
				event = await stripe.webhooks.constructEventAsync(
					payload,
					signature,
					config.webhookSecret,
					undefined,
					webhookCryptoProvider
				);
			} catch (cause) {
				// Translated into a domain error so the route can answer 400 without importing Stripe.
				throw new WebhookVerificationError(
					cause instanceof Error ? cause.message : 'unknown reason'
				);
			}

			return toBillingEvent(event);
		}
	};
}
