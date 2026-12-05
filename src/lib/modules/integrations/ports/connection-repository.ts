import type { IntegrationConnection, IntegrationConnectionStatus } from '../domain/connection';

export type { IntegrationConnection, IntegrationConnectionStatus } from '../domain/connection';

/** The fields a status change may touch. Everything else about a connection is immutable. */
export type ConnectionStatusPatch = {
	status: IntegrationConnectionStatus;
	credentialRef?: string;
	expiresAt?: string | null;
	refreshAfter?: string | null;
};

// Reads and writes the execution runtime and the connection lifecycle need. Every method is
// tenant-scoped so a connection can only be resolved or mutated by the tenant that owns it -- an
// adapter must put `organization_id` in the WHERE clause, not check it afterwards.
export interface ConnectionRepository {
	findById(organizationId: string, connectionId: string): Promise<IntegrationConnection | null>;
	listByOrganisation(organizationId: string): Promise<readonly IntegrationConnection[]>;
	save(connection: IntegrationConnection): Promise<void>;
	/** Returns the updated connection, or null when the tenant does not own that connection. */
	updateStatus(
		organizationId: string,
		connectionId: string,
		patch: ConnectionStatusPatch
	): Promise<IntegrationConnection | null>;
}
