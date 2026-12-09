import { verifySignedPayload, WebhookVerificationError } from '$lib/modules/webhooks/server';
import type { HookVerifier } from '../../ports/arrivals';

// An agent's webhook is signed the way every webhook here is (hex HMAC-SHA256 over the raw body), so
// the scheme is the `webhooks` module's, reached through its public entry point. Only the secret is
// the agent's own, held in its home.
export const hookVerifier: HookVerifier = {
	async verify(secret, payload, signature) {
		try {
			await verifySignedPayload(secret, payload, signature);
			return true;
		} catch (error) {
			if (error instanceof WebhookVerificationError) return false;
			throw error;
		}
	}
};
