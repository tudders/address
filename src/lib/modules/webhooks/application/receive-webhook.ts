import { acceptDelivery } from '../domain/delivery';
import type { WebhookSourceId } from '../domain/source';
import type { WebhooksDependencies } from './dependencies';

export interface ReceiveWebhookInput {
	readonly source: WebhookSourceId;
	/** The exact bytes received. Signature verification covers them, so never parse first. */
	readonly payload: string;
	readonly signature: string;
}

export type ReceiveWebhookResult = 'recorded' | 'duplicate';

/**
 * Verify first, admit second, record third. Senders deliver at-least-once, so the same delivery id
 * will arrive again after a timeout; the conditional insert makes the redelivery a no-op. Unlike
 * billing's `applyBillingEvent` there is no claim/release pair here, because recording the delivery
 * IS the entire unit of work -- there is no second step whose failure could strand a claim.
 */
export async function receiveWebhook(
	deps: WebhooksDependencies,
	input: ReceiveWebhookInput
): Promise<ReceiveWebhookResult> {
	const verified = await deps.verifierFor(input.source).verify(input.payload, input.signature);
	const delivery = acceptDelivery(input.source, verified, new Date());

	const recorded = await deps.repository.recordDelivery(delivery);
	return recorded ? 'recorded' : 'duplicate';
}
