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
	/**
	 * The one string field of `output` this operation can stream (agents stage 8). Absent: it never
	 * streams. Streamed text is provisional: the executor still validates the whole output, and it
	 * must equal what was streamed.
	 */
	streams?: string;
};

const OPERATION_ID = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;

function isObjectSchema(schema: JsonSchema): boolean {
	return typeof schema === 'object' && schema !== null && schema.type === 'object';
}

function isStringField(schema: JsonSchema, field: string): boolean {
	const properties = schema.properties;
	if (typeof properties !== 'object' || properties === null) return false;
	const property = (properties as Record<string, unknown>)[field];
	return (
		typeof property === 'object' &&
		property !== null &&
		(property as { type?: unknown }).type === 'string'
	);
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
	if (operation.streams !== undefined && !isStringField(operation.output, operation.streams)) {
		throw new Error(
			`Operation "${operation.id}" streams "${operation.streams}", which is not a string field of its output.`
		);
	}
	return Object.freeze(operation);
}
