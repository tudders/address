import type { IntegrationDependencies } from './dependencies';
import type { IntegrationCapabilityId } from '../domain/integration-capability';
import type { JsonSchema } from '../domain/integration-operation';

export type AvailableOperation = {
	connectionId: string;
	providerId: string;
	operationId: string;
	capability: IntegrationCapabilityId;
	summary: string;
	input: JsonSchema;
	output: JsonSchema;
};

export type ListAvailableOperationsInput = {
	organizationId: string;
	/** Restrict to these connections; omit to enumerate every connection the tenant owns. */
	connectionIds?: readonly string[];
};

/**
 * Enumerates the operations a tenant can run through its connections, with each operation's JSON
 * Schemas. This is the dynamic consumption mode: a workflow builder or an AI/MCP server calls this to
 * discover tools, then runs the chosen one with {@link executeOperation} by `connectionId` and
 * `operationId`.
 *
 * Only `active` connections are listed. A revoked, expired, or errored connection would advertise
 * operations the executor is going to reject, which for the AI/MCP path means handing a model tools
 * that cannot succeed.
 */
export async function listAvailableOperations(
	deps: IntegrationDependencies,
	request: ListAvailableOperationsInput
): Promise<readonly AvailableOperation[]> {
	const resolved = request.connectionIds
		? (
				await Promise.all(
					request.connectionIds.map((id) => deps.connections.findById(request.organizationId, id))
				)
			).filter((connection) => connection !== null)
		: await deps.connections.listByOrganisation(request.organizationId);
	const connections = resolved.filter((connection) => connection.status === 'active');

	const available: AvailableOperation[] = [];
	for (const connection of connections) {
		const provider = await deps.loadProvider(connection.providerId);
		for (const operation of provider.manifest.operations) {
			available.push({
				connectionId: connection.id,
				providerId: connection.providerId,
				operationId: operation.id,
				capability: operation.capability,
				summary: operation.summary,
				input: operation.input,
				output: operation.output
			});
		}
	}
	return available;
}
