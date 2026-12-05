import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const storageProbe = sqliteTable(
	'base_diagnostics_storage_probe',
	{
		id: text('id').primaryKey(),
		ownerId: text('owner_id').notNull(),
		label: text('label').notNull(),
		objectKey: text('object_key').notNull().unique(),
		kvKey: text('kv_key').notNull().unique(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [
		index('base_diagnostics_storage_probe_owner_created_idx').on(table.ownerId, table.createdAt)
	]
);
