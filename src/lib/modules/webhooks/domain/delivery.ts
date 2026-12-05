// The domain shape of "an outside system called us". A delivery is a fact to be recorded, not a
// command to be obeyed: this module's whole job is to verify, deduplicate, and keep it. What the
// product eventually does with a delivery belongs to whichever module owns that reaction.

import { MalformedDeliveryError } from './errors';
import type { WebhookSourceId } from './source';

/** What a source adapter hands over after the signature verified: the wire facts, nothing else. */
export interface VerifiedWebhook {
	/** The sender's id for this delivery. Redeliveries reuse it, which is how they are detected. */
	readonly deliveryId: string;
	readonly eventType: string;
	/** The exact bytes received. Kept raw so the record stays a faithful account of the wire. */
	readonly payload: string;
}

export interface WebhookDelivery extends VerifiedWebhook {
	readonly source: WebhookSourceId;
	readonly receivedAt: Date;
}

export const deliveryLimits = {
	deliveryId: 128,
	eventType: 128,
	/** Webhooks are notifications, not file transfers. A larger body should be fetched, not pushed. */
	payloadBytes: 64 * 1024
} as const;

/**
 * The one rule of admission: a verified webhook still has to be a well-formed delivery. Enforced
 * here, after signature verification, because a valid signature only proves who sent the bytes --
 * not that the bytes describe a recordable delivery.
 */
export function acceptDelivery(
	source: WebhookSourceId,
	verified: VerifiedWebhook,
	receivedAt: Date
): WebhookDelivery {
	if (!verified.deliveryId || verified.deliveryId.length > deliveryLimits.deliveryId) {
		throw new MalformedDeliveryError('a delivery id is required to detect redelivery');
	}
	if (!verified.eventType || verified.eventType.length > deliveryLimits.eventType) {
		throw new MalformedDeliveryError('an event type is required');
	}
	if (verified.payload.length > deliveryLimits.payloadBytes) {
		throw new MalformedDeliveryError(
			`payload exceeds ${deliveryLimits.payloadBytes} bytes; push a reference, not the data`
		);
	}

	return { source, ...verified, receivedAt };
}
