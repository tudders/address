export class WebhooksError extends Error {
	constructor(
		message: string,
		readonly code: string
	) {
		super(message);
		this.name = new.target.name;
	}
}

/**
 * A webhook body whose signature did not verify. Permanent by definition: the route answers 400 so
 * the sender stops retrying bytes we will never accept, where a processing failure answers 500 so
 * it retries.
 */
export class WebhookVerificationError extends WebhooksError {
	constructor(reason: string) {
		super(`Webhook signature verification failed: ${reason}`, 'webhook_verification_failed');
	}
}

/**
 * A correctly signed body that is not a recordable delivery (no id, no type, oversized). Also
 * permanent -- the sender would retry the same malformed bytes -- so it maps to 400, not 500.
 */
export class MalformedDeliveryError extends WebhooksError {
	constructor(reason: string) {
		super(`Webhook delivery is malformed: ${reason}`, 'malformed_delivery');
	}
}
