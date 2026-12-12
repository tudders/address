import { and, desc, eq, lt, or } from 'drizzle-orm';

import { getDb } from '$lib/platform/database/client';
import { decodeCursor, pageFrom } from '$lib/shared/keyset-cursor';
import { addressOf, type AgentListing, type Jurisdiction } from '../../domain/agent';
import * as schema from './schema';
import type { AgentDirectory } from '../../ports/agent-directory';

function toListing(row: schema.AgentListingRow): AgentListing {
	return {
		agentId: row.id,
		address: addressOf(row.id),
		name: row.name,
		purpose: row.purpose,
		organizationId: row.organizationId,
		bornByUserId: row.bornByUserId,
		jurisdiction: (row.jurisdiction as Jurisdiction) ?? null,
		bornAt: row.createdAt
	};
}

export function createAgentDirectory(d1: D1Database | D1DatabaseSession): AgentDirectory {
	const db = getDb(d1, schema);
	const table = schema.agentListing;

	return {
		async register(listing) {
			// A retried birth inserts the same id again; that is the same agent, not a conflict. A
			// second birth with one member's key loses to the first on the unique birth-key index.
			const result = await db
				.insert(table)
				.values({
					id: listing.agentId,
					organizationId: listing.organizationId,
					bornByUserId: listing.bornByUserId,
					name: listing.name,
					purpose: listing.purpose,
					profileVersion: 1,
					jurisdiction: listing.jurisdiction,
					birthKey: listing.birthKey ?? null,
					createdAt: listing.bornAt,
					updatedAt: listing.bornAt
				})
				.onConflictDoNothing()
				.run();
			return result.meta.changes > 0 ? 'registered' : 'exists';
		},

		async findByBirthKey(userId, birthKey) {
			const row = await db
				.select()
				.from(table)
				.where(and(eq(table.bornByUserId, userId), eq(table.birthKey, birthKey)))
				.get();
			return row ? toListing(row) : null;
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

		async firstInOrganisation(organizationId, limit) {
			// One range on (organization_id, created_at, id), answered from the index alone.
			const rows = await db
				.select({ id: table.id })
				.from(table)
				.where(eq(table.organizationId, organizationId))
				.orderBy(desc(table.createdAt), desc(table.id))
				.limit(limit)
				.all();
			return rows.map((row) => row.id);
		},

		async findInOrganisation(organizationId, agentId) {
			const row = await db
				.select()
				.from(table)
				.where(and(eq(table.id, agentId), eq(table.organizationId, organizationId)))
				.get();
			return row ? toListing(row) : null;
		},

		async findById(agentId) {
			const row = await db.select().from(table).where(eq(table.id, agentId)).get();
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
