import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { generateIntegrationRegistry } from './generate-integration-registry';

const id = process.argv[2];
if (!id || !/^[a-z][a-z0-9-]*$/.test(id)) {
	throw new Error('Usage: bun run integration:new <lowercase-kebab-case-provider-id>');
}

const providerDirectory = path.resolve('src/lib/modules/integrations/adapters/providers', id);
await mkdir(providerDirectory, { recursive: false });

const displayName = id
	.split('-')
	.map((part) => part[0].toUpperCase() + part.slice(1))
	.join(' ');

await Promise.all([
	Bun.write(
		path.join(providerDirectory, 'manifest.ts'),
		`import { INTEGRATION_CONTRACT_VERSION, defineIntegration } from '../../../domain/integration-manifest';

// Declare the capabilities this provider implements and import each operation from ./operations.
export const manifest = defineIntegration({
\tid: '${id}',
\tdisplayName: '${displayName}',
\tversion: '1.0.0',
\tcontractVersion: INTEGRATION_CONTRACT_VERSION,
\tauth: { type: 'oauth2', scopes: [] },
\tcapabilities: [],
\toperations: [],
\twebhooks: false,
\tpolling: false
});
`
	),
	Bun.write(
		path.join(providerDirectory, 'operations.ts'),
		`// Declare each typed action with input/output JSON Schemas, then list them in manifest.operations.
// An operation with an \`unknown\` payload is not a public contract; describe every shape.
//
// import { defineOperation } from '../../../domain/integration-operation';
//
// export const example = defineOperation({
// \tid: 'example.list',
// \tcapability: 'data.read',
// \tsummary: 'List example records.',
// \tinput: { type: 'object', additionalProperties: false, properties: {} },
// \toutput: { type: 'object', required: ['items'], properties: { items: { type: 'array' } } }
// });
export {};
`
	),
	Bun.write(
		path.join(providerDirectory, 'provider.ts'),
		`import type { IntegrationProvider } from '../../../ports/integration-provider';
import { manifest } from './manifest';

export function createProvider(): IntegrationProvider {
\treturn {
\t\tmanifest,
\t\tasync testConnection() {
\t\t\treturn { ok: false, error: { code: 'unavailable', message: 'Not implemented', retryable: false } };
\t\t},
\t\t// One handler per operation id declared in the manifest.
\t\toperations: {}
\t};
}
`
	),
	Bun.write(
		path.join(providerDirectory, 'provider.contract.test.ts'),
		`import { describe, expect, it } from 'vitest';
import { validateProviderContract } from '../../../application/provider-contract';
import { createProvider } from './provider';

describe('${id} integration contract', () => {
\tit('matches its manifest', () => {
\t\texpect(validateProviderContract(createProvider())).toEqual([]);
\t});
});
`
	),
	Bun.write(
		path.join(providerDirectory, 'auth.ts'),
		`// Map the platform's encrypted credential record into ${displayName} credentials here.
export type ${toPascalCase(id)}Credentials = Readonly<Record<string, string>>;
`
	),
	Bun.write(
		path.join(providerDirectory, 'client.ts'),
		`// Keep ${displayName} HTTP transport and vendor DTOs inside this provider package.
export class ${toPascalCase(id)}Client {
\tconstructor(private readonly credentials: Readonly<Record<string, string>>) {}

\tcredentialNames(): readonly string[] {
\t\treturn Object.keys(this.credentials);
\t}
}
`
	),
	Bun.write(
		path.join(providerDirectory, 'mapper.ts'),
		`// Translate vendor DTOs into integration-domain values here. Never leak vendor DTOs outward.
export function describe${toPascalCase(id)}Error(error: unknown): string {
\treturn error instanceof Error ? error.message : 'Unknown ${displayName} error';
}
`
	),
	Bun.write(
		path.join(providerDirectory, 'README.md'),
		`# ${displayName} integration

Own vendor transport, authentication mapping, webhooks, and DTO mapping here. Domain and route code
must depend on the integration contract, never this provider directly.
`
	)
]);

await generateIntegrationRegistry();
console.info(`Created integration provider: ${id}`);

function toPascalCase(value: string): string {
	return value
		.split('-')
		.map((part) => part[0].toUpperCase() + part.slice(1))
		.join('');
}
