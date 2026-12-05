import type { VerifiedWebhook } from '../domain/delivery';

/**
 * What a source's signing scheme must provide: prove the raw bytes came from the source, then
 * translate them into wire facts. One interface per source keeps the application ignorant of how a
 * given sender signs -- HMAC today, an SDK's verifier tomorrow -- exactly as billing is ignorant of
 * Stripe's scheme behind its gateway port.
 */
export interface WebhookVerifier {
	/**
	 * Verifies `payload` against `signature` and extracts the delivery facts.
	 * `payload` must be the exact bytes received; re-serialised JSON breaks verification.
	 * Throws `WebhookVerificationError` when the signature does not match.
	 */
	verify(payload: string, signature: string): Promise<VerifiedWebhook>;
}
