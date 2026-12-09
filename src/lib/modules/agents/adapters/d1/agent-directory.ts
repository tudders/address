import { and, desc, eq, lt, or } from 'drizzle-orm';

import { getDb } from '$lib/platform/database/client';
import { decodeCursor, pageFrom } from '$lib/shared/keyset-cursor';
import { addressOf, type AgentListing } from '../../domain/agent';
import * as schema from './schema';
import type { AgentDirectory } from '../../ports/agent-directory';

function toListing(row: schema.AgentListingRow): AgentListing {
	return {
		agentId: row.id,
		handle: row.handle,
		address: addressOf(row.handle),
		name: row.name,
		purpose: row.purpose,
		organizationId: row.organizationId,
		bornByUserId: row.bornByUserId,
		bornAt: row.createdAt
	};
}

export function createAgentDirectory(d1: D1Database | D1DatabaseSession): AgentDirectory {
	const db = getDb(d1, schema);
	const table = schema.agentListing;

	return {
		async claim(listing) {
			// The insert IS the uniqueness check: a taken handle conflicts and returns no row, with no
			// read-then-write race between two owners reaching for the same name.
			const inserted = await db
				.insert(table)
				.values({
					id: listing.agentId,
					organizationId: listing.organizationId,
					bornByUserId: listing.bornByUserId,
					handle: listing.handle,
					name: listing.name,
					purpose: listing.purpose,
					profileVersion: 1,
					createdAt: listing.bornAt,
					updatedAt: listing.bornAt
				})
				.onConflictDoNothing()
				.returning({ id: table.id });
			return inserted.length > 0 ? 'claimed' : 'taken';
		},

		async release(agentId) {
			// A compensating delete, not a lifecycle change: the agent was never born, so there is no
			// history to keep. Retiring a born agent is a status transition in a later stage.
			await db.delete(table).where(eq(table.id, agentId));
		},

		async listForOrganisation(organizationId, cursor, limit) {
			const after = decodeCursor(cursor);
			const rows = await db
				.select()
				.from(table)
				.where(
					and(
						eq(table.organizationId, organizationId),
						after
							? or(
									lt(table.createdAt, after.at),
									and(eq(table.createdAt, after.at), lt(table.id, after.id))
								)
							: undefined
					)
				)
				.orderBy(desc(table.createdAt), desc(table.id))
				.limit(limit + 1)
				.all();
			return pageFrom(rows.map(toListing), limit, (listing) => ({
				at: listing.bornAt,
				id: listing.agentId
			}));
		},

		async findInOrganisation(organizationId, handle) {
			const row = await db
				.select()
				.from(table)
				.where(and(eq(table.organizationId, organizationId), eq(table.handle, handle)))
				.get();
			return row ? toListing(row) : null;
		},

		async findByHandle(handle) {
			// The unique handle index answers this with one row.
			const row = await db.select().from(table).where(eq(table.handle, handle)).get();
			return row ? toListing(row) : null;
		},

		async project(projection) {
			await db
				.update(table)
				.set({
					name: projection.name,
					purpose: projection.purpose,
					profileVersion: projection.version,
					updatedAt: new Date()
				})
				.where(and(eq(table.id, projection.agentId), lt(table.profileVersion, projection.version)));
		}
	};
}
