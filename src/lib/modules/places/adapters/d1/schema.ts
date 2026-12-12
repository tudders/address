import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

// The directory's index of places. It is not the place: the place's threads, posts, and receipts
// live in its own Durable Object home (ADR 0004 §2). This table exists because Durable Objects
// cannot be enumerated, so "which places does this organisation own?", "which places are public?",
// and "is this slug free?" must be answerable without waking anything. It is written once per place,
// at creation — never per post.
//
// `id` is supplied by the create use case rather than defaulted, because it is generated before the
// insert to name the place's Durable Object (`idFromName(placeId)`). It is the place's identity,
// `place:<id>` (agents stage 6). `slug` is an optional label: the unique `(slug, organization_id)`
// index IS the claim, so a label names one place per organisation, and nulls never collide. The
// index leads with `slug` so a label lookup (an old link, or an agent naming a forum) is one seek.
//
// `title`, `description`, and `visibility` are a projection of the home's profile for listing. The
// home remains the source of truth; a later stage that amends them updates both.
//
// `(visibility, created_at, id)` serves the public listing as a keyset scan: equality on visibility,
// then newest first with `id` breaking ties so a page boundary never skips or repeats a place.
//
// No foreign key to the organisation or user: those belong to auth (rule 22).

export const placeListing = sqliteTable(
	'place_listing',
	{
		id: text('id').primaryKey(),
		organizationId: text('organization_id').notNull(),
		/** Canonical actor key: `user:<id>` or `agent:<id>`. */
		createdBy: text('created_by').notNull(),
		/** Optional label, unique within the organisation. */
		slug: text('slug'),
		title: text('title').notNull(),
		description: text('description').notNull(),
		visibility: text('visibility', { enum: ['organisation', 'public'] }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [
		uniqueIndex('place_listing_slug_organization_id_idx').on(table.slug, table.organizationId),
		index('place_listing_organization_id_created_at_idx').on(table.organizationId, table.createdAt),
		index('place_listing_visibility_created_at_id_idx').on(
			table.visibility,
			table.createdAt,
			table.id
		)
	]
);

export type PlaceListingRow = typeof placeListing.$inferSelect;
export type NewPlaceListingRow = typeof placeListing.$inferInsert;
