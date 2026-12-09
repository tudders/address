// The only server entry point for webhooks. Routes import this and nothing deeper.

import { createHmacWebhookVerifier } from './adapters/hmac/webhook-verifier';
import { createWebhookRepository } from './adapters/d1/webhook-repository';
import { receiveWebhook } from './application/receive-webhook';
import { sources } from './domain/source';
import type { ReceiveWebhookInput, ReceiveWebhookResult } from './application/receive-webhook';
import type { WebhookDelivery } from './domain/delivery';
import type { WebhooksDependencies } from './application/dependencies';

export { MalformedDeliveryError, WebhookVerificationError, WebhooksError } from './domain/errors';
export type { ReceiveWebhookInput, ReceiveWebhookResult } from './application/receive-webhook';
export type { WebhookDelivery } from './domain/delivery';

export function createWebhooks(env: Env) {
	const repository = createWebhookRepository(env.DB);

	// The secret is resolved per source and only when a delivery actually arrives: listing recorded
	// deliveries must work with no webhook configuration at all, so the app runs on a fresh clone.
	// The catalog names each source's env key; this is the one place a key becomes a secret.
	const deps: WebhooksDependencies = {
		repository,
		verifierFor(sourceId) {
			const source = sources[sourceId];
			const secret = (env as unknown as Record<string, string | undefined>)[source.secretEnvKey];
			if (!secret) {
				throw new Error(`${source.secretEnvKey} is required to receive ${source.label} webhooks.`);
			}
			return createHmacWebhookVerifier(secret);
		}
	};

	return {
		/**
		 * Verifies a raw webhook body and records it. Idempotent: a redelivered delivery id is
		 * reported as 'duplicate' and stored once. `payload` must be the exact bytes received.
		 */
		receive: (input: ReceiveWebhookInput): Promise<ReceiveWebhookResult> =>
			receiveWebhook(deps, input),

		/** Newest first. Requires no webhook secrets. */
		listDeliveries: (limit = 50): Promise<readonly WebhookDelivery[]> =>
			repository.listDeliveries(limit)
	};
}

export type Webhooks = ReturnType<typeof createWebhooks>;

/**
 * The receive pattern's signing scheme for a secret this module doesn't hold: hex HMAC-SHA256 over
 * the raw body, compared in constant time. For a module that keeps its own per-sender secrets (an
 * agent's webhook) so the scheme lives in one place. Throws `WebhookVerificationError` on mismatch.
 */
export function verifySignedPayload(
	secret: string,
	payload: string,
	signature: string
): Promise<string> {
	return createHmacWebhookVerifier(secret)
		.verify(payload, signature)
		.then((verified) => verified.payload);
}
