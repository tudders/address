import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

// The directory's index of agents. It is not the agent: the agent's truth lives in its own Durable
// Object home (ADR 0004). This table exists because Durable Objects cannot be enumerated, so
// "which agents does this organisation run?" and "is this handle free?" must be answerable without
// waking anything.
//
// `id` is supplied by the birth use case rather than defaulted, because it is generated before the
// insert to name the agent's Durable Object (`idFromName(agentId)`). The unique index on `handle` IS
// the claim: handles are global and permanent, and a second insert of the same handle fails.
//
// `name` and `purpose` are a projection of the home's profile for listing and later for `find`.
// The home remains the source of truth. A change reaches this table only through the home's outbox,
// and `profile_version` is the home's profile version at that point. A projection carrying an older
// version is ignored, so redelivered or reordered projections can never roll the listing back.
//
// The organisation index ends in `id`, so the keyset page (created_at, id) is answered from the index
// alone, however many agents an organisation has.
//
// No foreign key to the organisation or user: those belong to auth (rule 22).

export const agentListing = sqliteTable(
	'agent_listing',
	{
		id: text('id').primaryKey(),
		organizationId: text('organization_id').notNull(),
		bornByUserId: text('born_by_user_id').notNull(),
		handle: text('handle').notNull(),
		name: text('name').notNull(),
		purpose: text('purpose').notNull(),
		profileVersion: integer('profile_version').notNull().default(1),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [
		uniqueIndex('agent_listing_handle_idx').on(table.handle),
		index('agent_listing_organization_id_created_at_id_idx').on(
			table.organizationId,
			table.createdAt,
			table.id
		)
	]
);

export type AgentListingRow = typeof agentListing.$inferSelect;
export type NewAgentListingRow = typeof agentListing.$inferInsert;
