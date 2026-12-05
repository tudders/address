import type {
	ConnectionRepository,
	IntegrationConnection
} from '../../ports/connection-repository';

// Reference connection repository for tests and local development. A production adapter persists to
// D1 and enforces tenant scoping in the query. Keep the tenant check here identical in spirit: a
// connection is only ever returned or mutated for the tenant that owns it.
export type InMemoryConnectionRepository = ConnectionRepository & {
	readonly rows: readonly IntegrationConnection[];
};

export function createInMemoryConnectionRepository(
	seed: readonly IntegrationConnection[] = []
): InMemoryConnectionRepository {
	const rows = new Map<string, IntegrationConnection>(seed.map((row) => [row.id, row]));

	return {
		get rows() {
			return [...rows.values()];
		},
		async findById(organizationId, connectionId) {
			const row = rows.get(connectionId);
			return row && row.organizationId === organizationId ? row : null;
		},
		async listByOrganisation(organizationId) {
			return [...rows.values()].filter((row) => row.organizationId === organizationId);
		},
		async save(connection) {
			rows.set(connection.id, connection);
		},
		async updateStatus(organizationId, connectionId, patch) {
			const row = rows.get(connectionId);
			if (!row || row.organizationId !== organizationId) return null;

			const updated: IntegrationConnection = {
				...row,
				status: patch.status,
				credentialRef: patch.credentialRef ?? row.credentialRef,
				expiresAt: patch.expiresAt === undefined ? row.expiresAt : patch.expiresAt,
				refreshAfter: patch.refreshAfter === undefined ? row.refreshAfter : patch.refreshAfter,
				updatedAt: new Date().toISOString()
			};
			rows.set(connectionId, updated);
			return updated;
		}
	};
}
