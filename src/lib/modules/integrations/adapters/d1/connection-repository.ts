import { and, eq } from 'drizzle-orm';

import { getDb } from '$lib/platform/database/client';
import * as schema from './schema';
import type {
	ConnectionRepository,
	IntegrationConnection
} from '../../ports/connection-repository';

type ConnectionRow = typeof schema.integrationConnection.$inferSelect;

function toConnection(row: ConnectionRow): IntegrationConnection {
	return {
		id: row.id,
		organizationId: row.organizationId,
		providerId: row.providerId,
		externalAccountId: row.externalAccountId,
		displayName: row.displayName,
		authMode: row.authMode,
		credentialRef: row.credentialRef,
		grantedScopes: parseScopes(row.grantedScopes),
		status: row.status,
		expiresAt: row.expiresAt,
		refreshAfter: row.refreshAfter,
		createdBy: row.createdBy,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt
	};
}

// Scopes are stored as a JSON array in one column: they are read and written whole, never queried,
// so a second table would buy nothing. A row that somehow holds invalid JSON degrades to no scopes
// rather than breaking the whole listing.
function parseScopes(value: string): readonly string[] {
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === 'string') : [];
	} catch {
		return [];
	}
}

export function createConnectionRepository(d1: D1Database): ConnectionRepository {
	const db = getDb(d1, schema);

	return {
		async findById(organizationId, connectionId) {
			// Tenant scoping lives in the WHERE clause, not in a check afterwards: a query that can
			// return another tenant's row is one forgotten `if` away from leaking it.
			const row = await db
				.select()
				.from(schema.integrationConnection)
				.where(
					and(
						eq(schema.integrationConnection.organizationId, organizationId),
						eq(schema.integrationConnection.id, connectionId)
					)
				)
				.get();
			return row ? toConnection(row) : null;
		},

		async listByOrganisation(organizationId) {
			const rows = await db
				.select()
				.from(schema.integrationConnection)
				.where(eq(schema.integrationConnection.organizationId, organizationId))
				.all();
			return rows.map(toConnection);
		},

		async save(connection) {
			await db.insert(schema.integrationConnection).values({
				id: connection.id,
				organizationId: connection.organizationId,
				providerId: connection.providerId,
				externalAccountId: connection.externalAccountId,
				displayName: connection.displayName,
				authMode: connection.authMode,
				credentialRef: connection.credentialRef,
				grantedScopes: JSON.stringify(connection.grantedScopes),
				status: connection.status,
				expiresAt: connection.expiresAt,
				refreshAfter: connection.refreshAfter,
				createdBy: connection.createdBy,
				createdAt: connection.createdAt,
				updatedAt: connection.updatedAt
			});
		},

		async updateStatus(organizationId, connectionId, patch) {
			const updated = await db
				.update(schema.integrationConnection)
				.set({
					status: patch.status,
					...(patch.credentialRef === undefined ? {} : { credentialRef: patch.credentialRef }),
					...(patch.expiresAt === undefined ? {} : { expiresAt: patch.expiresAt }),
					...(patch.refreshAfter === undefined ? {} : { refreshAfter: patch.refreshAfter }),
					updatedAt: new Date().toISOString()
				})
				.where(
					and(
						eq(schema.integrationConnection.organizationId, organizationId),
						eq(schema.integrationConnection.id, connectionId)
					)
				)
				.returning();

			// No row updated means the tenant does not own that connection, which the caller reports as
			// an unknown connection rather than a failed write.
			return updated[0] ? toConnection(updated[0]) : null;
		}
	};
}
