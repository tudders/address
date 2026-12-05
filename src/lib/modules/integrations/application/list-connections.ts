import { toConnectionSummary, type ConnectionSummary } from '../domain/connection';
import type { IntegrationDependencies } from './dependencies';

export type ListConnectionsInput = {
	organizationId: string;
};

/**
 * Every connection the tenant owns, in the shape a page may receive: no credential refs, no tenant
 * or user ids. Revoked connections are included -- the control plane has to show what was revoked,
 * unlike {@link listAvailableOperations}, which lists only what can actually run.
 */
export async function listConnections(
	deps: IntegrationDependencies,
	request: ListConnectionsInput
): Promise<readonly ConnectionSummary[]> {
	const connections = await deps.connections.listByOrganisation(request.organizationId);
	return connections
		.map(toConnectionSummary)
		.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}
