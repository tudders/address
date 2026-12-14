import type { IntegrationCapabilityId } from './integration-capability';
import type { IntegrationOperation } from './integration-operation';

export const INTEGRATION_CONTRACT_VERSION = 1 as const;

/**
 * How a tenant authorizes a connection.
 *
 * `oauth2` carries a `flow` because the two OAuth flows are not interchangeable here:
 * `authorization-code` needs a browser redirect and a state-bound callback, while
 * `client-credentials` is a direct machine-to-machine exchange whose client id and secret the tenant
 * can paste into a form. The connection lifecycle branches on that distinction, not on `type`.
 *
 * `fields` names the credential fields a tenant supplies. For `client-credentials` that is normally
 * the client id and secret; `authorization-code` leaves it empty because the tenant supplies nothing
 * directly -- the callback does.
 */
export type IntegrationAuth =
	| {
			type: 'oauth2';
			flow: 'authorization-code' | 'client-credentials';
			scopes: readonly string[];
			fields?: readonly string[];
	  }
	| { type: 'api-key'; fields: readonly string[] }
	| { type: 'custom' };

export type IntegrationAuthMode = IntegrationAuth['type'];

export type IntegrationManifest = {
	id: string;
	displayName: string;
	version: string;
	contractVersion: typeof INTEGRATION_CONTRACT_VERSION;
	auth: IntegrationAuth;
	/** Vendor-neutral capabilities this provider implements. */
	capabilities: readonly IntegrationCapabilityId[];
	/** Typed actions, each with input/output JSON Schemas. */
	operations: readonly IntegrationOperation[];
	webhooks: boolean;
	polling: boolean;
	/**
	 * A provider that exists only for the E2E run (`APP_ENV=test`), such as the test model
	 * providers. Anywhere else it is not in the catalogue and cannot be loaded, so it can be neither
	 * connected nor run (`adapters/integration-catalog.ts`, `adapters/provider-loader.ts`).
	 */
	testOnly?: boolean;
};

export function defineIntegration(manifest: IntegrationManifest): IntegrationManifest {
	if (!/^[a-z][a-z0-9-]*$/.test(manifest.id)) {
		throw new Error(`Integration id "${manifest.id}" must be a lowercase kebab-case slug.`);
	}
	if (new Set(manifest.capabilities).size !== manifest.capabilities.length) {
		throw new Error(`Integration "${manifest.id}" declares duplicate capabilities.`);
	}
	const operationIds = manifest.operations.map((operation) => operation.id);
	if (new Set(operationIds).size !== operationIds.length) {
		throw new Error(`Integration "${manifest.id}" declares duplicate operation ids.`);
	}
	const capabilities = new Set<string>(manifest.capabilities);
	for (const operation of manifest.operations) {
		if (!capabilities.has(operation.capability)) {
			throw new Error(
				`Integration "${manifest.id}" operation "${operation.id}" uses capability "${operation.capability}" not listed in its manifest capabilities.`
			);
		}
	}
	return Object.freeze(manifest);
}
