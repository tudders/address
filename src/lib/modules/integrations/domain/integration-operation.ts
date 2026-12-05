import { isIntegrationCapability, type IntegrationCapabilityId } from './integration-capability';

// An operation is one typed action a provider advertises and a connection can run. It carries JSON
// Schemas for its input and output so the same descriptor powers both consumption modes: typed
// capability code validates against them, and dynamic callers (workflow builders, MCP/AI servers)
// enumerate them as tool schemas. An action id with an `unknown` payload is not a public contract;
// every operation must describe its shape.

export type JsonSchema = Record<string, unknown>;

export type IntegrationOperation = {
	/** Dotted, stable id such as `chat.complete` or `billing.list-invoices`. */
	id: string;
	capability: IntegrationCapabilityId;
	summary: string;
	input: JsonSchema;
	output: JsonSchema;
};

const OPERATION_ID = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;

function isObjectSchema(schema: JsonSchema): boolean {
	return typeof schema === 'object' && schema !== null && schema.type === 'object';
}

export function defineOperation(operation: IntegrationOperation): IntegrationOperation {
	if (!OPERATION_ID.test(operation.id)) {
		throw new Error(`Operation id "${operation.id}" must be a dotted lowercase slug.`);
	}
	if (!isIntegrationCapability(operation.capability)) {
		throw new Error(
			`Operation "${operation.id}" declares unknown capability "${operation.capability}".`
		);
	}
	if (!isObjectSchema(operation.input)) {
		throw new Error(`Operation "${operation.id}" needs an object input schema.`);
	}
	if (!isObjectSchema(operation.output)) {
		throw new Error(`Operation "${operation.id}" needs an object output schema.`);
	}
	return Object.freeze(operation);
}
