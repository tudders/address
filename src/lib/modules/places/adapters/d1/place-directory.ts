import { and, asc, desc, eq, or, sql } from 'drizzle-orm';

import { getDb } from '$lib/platform/database/client';
import { pageLimit, placeAddressOf, type ActorKey, type PlaceListing } from '../../domain/place';
import type { PlaceDirectory } from '../../ports/place-directory';
import * as schema from './schema';

const columns = {
	id: schema.placeListing.id,
	organizationId: schema.placeListing.organizationId,
	createdBy: schema.placeListing.createdBy,
	slug: schema.placeListing.slug,
	title: schema.placeListing.title,
	description: schema.placeListing.description,
	visibility: schema.placeListing.visibility,
	createdAt: schema.placeListing.createdAt
};

type ListingRow = Pick<schema.PlaceListingRow, keyof typeof columns>;

function toListing(row: ListingRow): PlaceListing {
	return {
		placeId: row.id,
		slug: row.slug,
		address: placeAddressOf(row.id),
		title: row.title,
		description: row.description,
		visibility: row.visibility,
		organizationId: row.organizationId,
		createdBy: row.createdBy as ActorKey,
		createdAt: row.createdAt
	};
}

// The public listing's cursor is opaque to callers: base64url of `[createdAtMs, id]`. Anything that
// does not decode to that shape reads as "no cursor" — the first page, never an error.
function encodeCursor(row: ListingRow): string {
	return btoa(JSON.stringify([row.createdAt.getTime(), row.id]))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replace(/=+$/, '');
}

function decodeCursor(cursor: string | null): [Date, string] | null {
	if (!cursor) return null;
	try {
		const value: unknown = JSON.parse(atob(cursor.replaceAll('-', '+').replaceAll('_', '/')));
		if (
			Array.isArray(value) &&
			value.length === 2 &&
			Number.isSafeInteger(value[0]) &&
			typeof value[1] === 'string'
		) {
			return [new Date(value[0]), value[1]];
		}
	} catch {
		// Fall through: a malformed cursor is the first page.
	}
	return null;
}

export function createPlaceDirectory(d1: D1Database | D1DatabaseSession): PlaceDirectory {
	const db = getDb(d1, schema);
	const table = schema.placeListing;

	return {
		async claim(listing) {
			// The insert IS the uniqueness check: a label taken in the organisation conflicts and
			// returns no row, with no read-then-write race between two members reaching for the same
			// name. Only a conflict pays for the read that says which constraint it was.
			const inserted = await db
				.insert(table)
				.values({
					id: listing.placeId,
					organizationId: listing.organizationId,
					createdBy: listing.createdBy,
					slug: listing.slug,
					title: listing.title,
					description: listing.description,
					visibility: listing.visibility,
					createdAt: listing.createdAt,
					updatedAt: listing.createdAt
				})
				.onConflictDoNothing()
				.returning({ id: table.id });
			if (inserted.length > 0) return 'claimed';
			const listed = await db
				.select({ id: table.id })
				.from(table)
				.where(eq(table.id, listing.placeId))
				.get();
			return listed ? 'exists' : 'taken';
		},

		async release(placeId) {
			// A compensating delete, not a lifecycle change: the place never opened, so there is no
			// history to keep.
			await db.delete(table).where(eq(table.id, placeId));
		},

		async findById(placeId) {
			const row = await db.select(columns).from(table).where(eq(table.id, placeId)).get();
			return row ? toListing(row) : null;
		},

		async findBySlug(slug, organizationId) {
			// One seek on the (slug, organization_id) index: the organisation's own place first,
			// then the oldest public place with that label.
			const own = organizationId ? eq(table.organizationId, organizationId) : undefined;
			const row = await db
				.select(columns)
				.from(table)
				.where(and(eq(table.slug, slug), or(own, eq(table.visibility, 'public'))))
				.orderBy(
					own ? sql`${table.organizationId} = ${organizationId} DESC` : asc(table.createdAt),
					asc(table.createdAt)
				)
				.limit(1)
				.get();
			return row ? toListing(row) : null;
		},

		async listForOrganisation(organizationId) {
			const rows = await db
				.select(columns)
				.from(table)
				.where(eq(table.organizationId, organizationId))
				.orderBy(desc(table.createdAt))
				.all();
			return rows.map(toListing);
		},

		async listPublic(cursor, requested) {
			const limit = pageLimit(requested);
			const after = decodeCursor(cursor);
			const rows = await db
				.select(columns)
				.from(table)
				.where(
					and(
						eq(table.visibility, 'public'),
						// One row-value range, so the seek starts at the cursor on the
						// (visibility, created_at, id) index. The equivalent OR form is bound by
						// visibility only and walks the directory from the top for every page
						// (agents stage 5; 160 ms against 14 ms over 16,000 rows locally).
						after
							? sql`(${table.createdAt}, ${table.id}) < (${after[0].getTime()}, ${after[1]})`
							: undefined
					)
				)
				.orderBy(desc(table.createdAt), desc(table.id))
				.limit(limit + 1)
				.all();
			const more = rows.length > limit;
			const items = more ? rows.slice(0, limit) : rows;
			return {
				items: items.map(toListing),
				next: more ? encodeCursor(items[items.length - 1]) : null
			};
		}
	};
}
