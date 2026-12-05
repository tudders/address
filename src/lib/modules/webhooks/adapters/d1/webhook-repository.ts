import { desc } from 'drizzle-orm';

import { getDb } from '$lib/platform/database/client';
import { isWebhookSourceId } from '../../domain/source';
import * as schema from './schema';
import type { WebhookDelivery } from '../../domain/delivery';
import type { WebhookRepository } from '../../ports/webhook-repository';

export function createWebhookRepository(d1: D1Database): WebhookRepository {
	const db = getDb(d1, schema);

	return {
		async recordDelivery(delivery): Promise<boolean> {
			// The insert IS the idempotency check. `onConflictDoNothing` returns no rows when
			// (source, deliveryId) already exists, which is how a redelivery is detected without a
			// read-then-write race against the sender's retry.
			const inserted = await db
				.insert(schema.webhookDelivery)
				.values({
					source: delivery.source,
					deliveryId: delivery.deliveryId,
					eventType: delivery.eventType,
					payload: delivery.payload,
					receivedAt: delivery.receivedAt
				})
				.onConflictDoNothing()
				.returning({ id: schema.webhookDelivery.id });

			return inserted.length > 0;
		},

		async listDeliveries(limit): Promise<readonly WebhookDelivery[]> {
			const rows = await db
				.select()
				.from(schema.webhookDelivery)
				.orderBy(desc(schema.webhookDelivery.receivedAt))
				.limit(limit)
				.all();

			// A source removed from the catalog stops appearing, exactly as billing drops rows for a
			// deleted plan: the catalog is the source of truth for what exists.
			return rows
				.filter((row) => isWebhookSourceId(row.source))
				.map((row) => ({
					source: row.source as WebhookDelivery['source'],
					deliveryId: row.deliveryId,
					eventType: row.eventType,
					payload: row.payload,
					receivedAt: row.receivedAt
				}));
		}
	};
}
