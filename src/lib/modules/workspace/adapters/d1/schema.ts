import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const item = sqliteTable(
	'base_workspace_item',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		ownerId: text('owner_id').notNull(),
		title: text('title').notNull(),
		status: text('status', { enum: ['active', 'archived'] })
			.notNull()
			.default('active'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [index('base_workspace_item_owner_created_idx').on(table.ownerId, table.createdAt)]
);

export type Item = typeof item.$inferSelect;
export type NewItem = typeof item.$inferInsert;
