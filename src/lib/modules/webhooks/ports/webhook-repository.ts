import type { WebhookDelivery } from '../domain/delivery';

export interface WebhookRepository {
	/**
	 * Records a delivery if and only if (source, deliveryId) has not been recorded before.
	 * Returns false for a redelivery. The insert must BE the idempotency check -- a read-then-write
	 * would race against the sender's own retry.
	 */
	recordDelivery(delivery: WebhookDelivery): Promise<boolean>;

	/** Newest first. */
	listDeliveries(limit: number): Promise<readonly WebhookDelivery[]>;
}
