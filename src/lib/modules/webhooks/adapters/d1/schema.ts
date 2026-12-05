import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

// One table, and its unique index IS the idempotency mechanism: (source, delivery_id) can only be
// inserted once, so a redelivered webhook fails to insert and is reported as a duplicate rather
// than recorded twice. Delivery ids are unique per sender, not globally, hence the compound key.

export const webhookDelivery = sqliteTable(
	'base_webhook_delivery',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		source: text('source').notNull(),
		deliveryId: text('delivery_id').notNull(),
		eventType: text('event_type').notNull(),
		/** The exact bytes received, kept raw as a faithful record of the wire. */
		payload: text('payload').notNull(),
		receivedAt: integer('received_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [
		uniqueIndex('base_webhook_delivery_source_delivery_idx').on(table.source, table.deliveryId),
		index('base_webhook_delivery_received_idx').on(table.receivedAt)
	]
);
