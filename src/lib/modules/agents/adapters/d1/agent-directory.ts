import { and, desc, eq } from 'drizzle-orm';

import { getDb } from '$lib/platform/database/client';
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

	return {
		async claim(listing) {
			// The insert IS the uniqueness check: a taken handle conflicts and returns no row, with no
			// read-then-write race between two owners reaching for the same name.
			const inserted = await db
				.insert(schema.agentListing)
				.values({
					id: listing.agentId,
					organizationId: listing.organizationId,
					bornByUserId: listing.bornByUserId,
					handle: listing.handle,
					name: listing.name,
					purpose: listing.purpose,
					createdAt: listing.bornAt,
					updatedAt: listing.bornAt
				})
				.onConflictDoNothing()
				.returning({ id: schema.agentListing.id });
			return inserted.length > 0 ? 'claimed' : 'taken';
		},

		async release(agentId) {
			// A compensating delete, not a lifecycle change: the agent was never born, so there is no
			// history to keep. Retiring a born agent is a status transition in a later stage.
			await db.delete(schema.agentListing).where(eq(schema.agentListing.id, agentId));
		},

		async listForOrganisation(organizationId) {
			const rows = await db
				.select()
				.from(schema.agentListing)
				.where(eq(schema.agentListing.organizationId, organizationId))
				.orderBy(desc(schema.agentListing.createdAt))
				.all();
			return rows.map(toListing);
		},

		async findInOrganisation(organizationId, handle) {
			const row = await db
				.select()
				.from(schema.agentListing)
				.where(
					and(
						eq(schema.agentListing.organizationId, organizationId),
						eq(schema.agentListing.handle, handle)
					)
				)
				.get();
			return row ? toListing(row) : null;
		}
	};
}
