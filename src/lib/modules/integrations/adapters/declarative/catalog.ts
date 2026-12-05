import catalogSource from '$lib/config/integrations.json';
import { isIntegrationCapability } from '../../domain/integration-capability';
import { toManifest } from '../../domain/integration-descriptor';
import type {
	CredentialPlacement,
	IntegrationDescriptor
} from '../../domain/integration-descriptor';
import type { IntegrationManifest } from '../../domain/integration-manifest';

// Loads the app's declared integrations. The catalog is data an app owns and edits -- three entries
// for one product, twenty-seven for another -- so it is validated here, once, at module load: a
// malformed catalog fails the build and the first request, never one tenant's execution.
//
// Validation is written out rather than delegated to the shared JSON Schema validator. That
// validator guards data arriving from users; this file is developer-authored configuration whose
// operations *contain* JSON Schemas, and the error a developer needs names the integration and the
// field, not a schema pointer.

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const AUTH_TYPES = new Set(['api-key', 'oauth2-client-credentials', 'oauth2-authorization-code']);

function fail(where: string, problem: string): never {
	throw new Error(`Integration catalog: ${where} ${problem}.`);
}

function asRecord(value: unknown, where: string): Record<string, unknown> {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		fail(where, 'must be an object');
	}
	return value as Record<string, unknown>;
}

function asString(value: unknown, where: string): string {
	if (typeof value !== 'string' || value.trim() === '') fail(where, 'must be a non-empty string');
	return value;
}

function asArray(value: unknown, where: string): unknown[] {
	if (!Array.isArray(value)) fail(where, 'must be an array');
	return value;
}

function asStringArray(value: unknown, where: string): string[] {
	return asArray(value, where).map((entry, index) => asString(entry, `${where}[${index}]`));
}

function readPlacement(raw: unknown, where: string): CredentialPlacement | undefined {
	if (raw === undefined) return undefined;
	const value = asRecord(raw, where);
	const location = asString(value.in, `${where}.in`);
	if (location !== 'header' && location !== 'query') {
		return fail(`${where}.in`, 'must be "header" or "query"');
	}
	return {
		in: location,
		name: asString(value.name, `${where}.name`),
		...(value.prefix === undefined ? {} : { prefix: asString(value.prefix, `${where}.prefix`) })
	};
}

function readAuth(raw: unknown, where: string): IntegrationDescriptor['auth'] {
	const auth = asRecord(raw, where);
	const type = asString(auth.type, `${where}.type`);
	if (!AUTH_TYPES.has(type)) fail(`${where}.type`, `must be one of ${[...AUTH_TYPES].join(', ')}`);

	const placement = readPlacement(auth.placement, `${where}.placement`);

	if (type === 'api-key') {
		const fields = asStringArray(auth.fields, `${where}.fields`);
		if (fields.length === 0) fail(`${where}.fields`, 'must name at least one credential field');
		return { type, fields, placement };
	}

	if (type === 'oauth2-authorization-code') {
		return {
			type,
			authorizationUrl: asString(auth.authorizationUrl, `${where}.authorizationUrl`),
			tokenUrl: asString(auth.tokenUrl, `${where}.tokenUrl`),
			scopes: auth.scopes === undefined ? [] : asStringArray(auth.scopes, `${where}.scopes`),
			// Named, not inlined: the values are Worker secrets, and a catalog file is committed.
			clientIdEnv: asString(auth.clientIdEnv, `${where}.clientIdEnv`),
			clientSecretEnv: asString(auth.clientSecretEnv, `${where}.clientSecretEnv`),
			...(auth.pkce === undefined ? {} : { pkce: auth.pkce !== false }),
			...(auth.accountIdPath === undefined
				? {}
				: { accountIdPath: asString(auth.accountIdPath, `${where}.accountIdPath`) }),
			placement
		};
	}

	return {
		type: 'oauth2-client-credentials',
		tokenUrl: asString(auth.tokenUrl, `${where}.tokenUrl`),
		...(auth.scope === undefined ? {} : { scope: asString(auth.scope, `${where}.scope`) }),
		...(auth.fields === undefined ? {} : { fields: asStringArray(auth.fields, `${where}.fields`) }),
		placement
	};
}

function readOperation(raw: unknown, where: string): IntegrationDescriptor['operations'][number] {
	const operation = asRecord(raw, where);
	const capability = asString(operation.capability, `${where}.capability`);
	if (!isIntegrationCapability(capability)) {
		fail(`${where}.capability`, `names "${capability}", which this platform does not define`);
	}

	const request = asRecord(operation.request, `${where}.request`);
	const method = asString(request.method, `${where}.request.method`);
	if (!HTTP_METHODS.has(method)) {
		fail(`${where}.request.method`, `must be one of ${[...HTTP_METHODS].join(', ')}`);
	}

	return {
		id: asString(operation.id, `${where}.id`),
		capability,
		summary: asString(operation.summary, `${where}.summary`),
		request: {
			method: method as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
			path: asString(request.path, `${where}.request.path`),
			...(request.query === undefined
				? {}
				: { query: asStringArray(request.query, `${where}.request.query`) }),
			...(request.body === undefined
				? {}
				: { body: asStringArray(request.body, `${where}.request.body`) })
		},
		...(operation.input === undefined
			? {}
			: { input: asRecord(operation.input, `${where}.input`) }),
		output: asRecord(operation.output, `${where}.output`)
	};
}

function readDescriptor(raw: unknown, index: number): IntegrationDescriptor {
	const where = `integrations[${index}]`;
	const descriptor = asRecord(raw, where);
	const id = asString(descriptor.id, `${where}.id`);
	const baseUrl = asString(descriptor.baseUrl, `${where}.baseUrl`);
	if (!/^https?:\/\//.test(baseUrl)) fail(`${where}.baseUrl`, 'must be an http(s) URL');

	const operations = asArray(descriptor.operations, `${id}.operations`).map((operation, position) =>
		readOperation(operation, `${id}.operations[${position}]`)
	);
	if (operations.length === 0) fail(`${id}.operations`, 'must declare at least one operation');

	return {
		id,
		displayName: asString(descriptor.displayName, `${id}.displayName`),
		version: asString(descriptor.version, `${id}.version`),
		baseUrl,
		auth: readAuth(descriptor.auth, `${id}.auth`),
		...(descriptor.capabilities === undefined
			? {}
			: { capabilities: asStringArray(descriptor.capabilities, `${id}.capabilities`) }),
		operations
	};
}

function loadCatalog(source: unknown): readonly IntegrationDescriptor[] {
	const catalog = asRecord(source, 'the catalog file');
	const descriptors = asArray(catalog.integrations, 'integrations').map(readDescriptor);

	const ids = new Set<string>();
	for (const descriptor of descriptors) {
		if (ids.has(descriptor.id)) fail(descriptor.id, 'is declared more than once');
		ids.add(descriptor.id);
	}
	return descriptors;
}

export const declarativeDescriptors: readonly IntegrationDescriptor[] = loadCatalog(catalogSource);

// Built eagerly so a descriptor that `toManifest` rejects -- unknown capability, bad operation id, a
// path placeholder missing from its input schema -- surfaces at load with the integration named.
export const declarativeManifests: readonly IntegrationManifest[] =
	declarativeDescriptors.map(toManifest);

export function findDescriptor(id: string): IntegrationDescriptor | undefined {
	return declarativeDescriptors.find((descriptor) => descriptor.id === id);
}
