import { defineIntegration, INTEGRATION_CONTRACT_VERSION } from './integration-manifest';
import { defineOperation } from './integration-operation';
import { isIntegrationCapability } from './integration-capability';
import type { IntegrationAuth, IntegrationManifest } from './integration-manifest';
import type { IntegrationCapabilityId } from './integration-capability';
import type { JsonSchema } from './integration-operation';

// A descriptor is one integration declared as data instead of code. An app ships a JSON catalog of
// them -- three for one product, twenty-seven for another -- and the platform turns each into the
// same `IntegrationManifest` a hand-written provider produces. Nothing downstream can tell the
// difference: the same executor runs both, the same UI renders both, the same vault holds both sets
// of credentials.
//
// Descriptors cover the common case: an HTTP API with an API key or an OAuth client-credentials
// exchange, whose operations are requests to fixed endpoints. A vendor needing pagination cursors,
// request signing, or a non-HTTP transport is a code plug-in under `adapters/providers/`, which is
// exactly the seam that exists for it. Do not grow this format into a programming language.

/** Where a resolved token or key is placed on the outbound request. */
export type CredentialPlacement = {
	in: 'header' | 'query';
	name: string;
	/** Prepended to the value, e.g. `Bearer ` for an Authorization header. */
	prefix?: string;
};

export type DescriptorAuth =
	| {
			type: 'api-key';
			/** Credential fields the tenant supplies. The first is the one sent on requests. */
			fields: readonly string[];
			placement?: CredentialPlacement;
	  }
	| {
			type: 'oauth2-client-credentials';
			tokenUrl: string;
			scope?: string;
			/** Defaults to `clientId` and `clientSecret`. */
			fields?: readonly string[];
			placement?: CredentialPlacement;
	  }
	| {
			/**
			 * The flow HubSpot, Xero, Google, and most SaaS vendors use: the tenant is redirected to the
			 * vendor, consents, and the vendor calls back with a short-lived code that is exchanged for
			 * an access token and a refresh token.
			 *
			 * The client id and secret here are the *app's* -- one registration the operator makes with
			 * the vendor, shared by every tenant -- so they live in Worker secrets, named by
			 * `clientIdEnv` and `clientSecretEnv`. Only the resulting tokens are tenant data.
			 */
			type: 'oauth2-authorization-code';
			authorizationUrl: string;
			tokenUrl: string;
			scopes: readonly string[];
			clientIdEnv: string;
			clientSecretEnv: string;
			/** PKCE. On by default: it costs nothing and closes code interception. */
			pkce?: boolean;
			/**
			 * Dotted path into the token response holding the vendor's account id, when it returns one
			 * (HubSpot's `hub_id`, for instance). Omitted means the account is not identified.
			 */
			accountIdPath?: string;
			/** How the access token is presented on API calls. Defaults to a bearer header. */
			placement?: CredentialPlacement;
	  };

export type DescriptorOperation = {
	id: string;
	capability: string;
	summary: string;
	request: {
		method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
		/**
		 * Appended to `baseUrl`. `{name}` placeholders are filled from the operation input and are
		 * URL-encoded; every placeholder must be a required property of the input schema.
		 */
		path: string;
		/** Input properties to send as query parameters. */
		query?: readonly string[];
		/** Input properties to send as a JSON body. Omit to send no body. */
		body?: readonly string[];
	};
	input?: JsonSchema;
	output: JsonSchema;
};

export type IntegrationDescriptor = {
	id: string;
	displayName: string;
	version: string;
	baseUrl: string;
	auth: DescriptorAuth;
	capabilities?: readonly string[];
	operations: readonly DescriptorOperation[];
};

/** The shape of `src/lib/config/integrations.json`. */
export type IntegrationCatalogFile = {
	integrations: readonly IntegrationDescriptor[];
};

const DEFAULT_OAUTH_FIELDS = ['clientId', 'clientSecret'] as const;
const PLACEHOLDER = /\{([a-zA-Z][a-zA-Z0-9_]*)\}/g;

export function credentialFieldsOf(auth: DescriptorAuth): readonly string[] {
	if (auth.type === 'api-key') return auth.fields;
	// An authorization-code connection's credentials come from the vendor, not from a form.
	if (auth.type === 'oauth2-authorization-code') return [];
	return auth.fields ?? DEFAULT_OAUTH_FIELDS;
}

/** Credential field holding the value sent on API calls, for each auth style. */
export const ACCESS_TOKEN_FIELD = 'accessToken';
export const REFRESH_TOKEN_FIELD = 'refreshToken';

export function placementOf(auth: DescriptorAuth): CredentialPlacement {
	return auth.placement ?? { in: 'header', name: 'Authorization', prefix: 'Bearer ' };
}

export function pathPlaceholders(path: string): readonly string[] {
	return [...path.matchAll(PLACEHOLDER)].map((match) => match[1]);
}

/**
 * Converts a descriptor into a manifest, applying the same validation a hand-written provider gets:
 * `defineIntegration` and `defineOperation` reject a bad id, an unknown capability, a duplicate
 * operation, or a missing schema. A malformed catalog therefore fails at load with a message naming
 * the integration, rather than at the first execution.
 */
export function toManifest(descriptor: IntegrationDescriptor): IntegrationManifest {
	const operations = descriptor.operations.map((operation) =>
		defineOperation({
			id: operation.id,
			capability: assertCapability(descriptor.id, operation),
			summary: operation.summary,
			input: normalizeInput(descriptor.id, operation),
			output: operation.output
		})
	);

	const declared = descriptor.capabilities ?? operations.map((operation) => operation.capability);
	return defineIntegration({
		id: descriptor.id,
		displayName: descriptor.displayName,
		version: descriptor.version,
		contractVersion: INTEGRATION_CONTRACT_VERSION,
		auth: toManifestAuth(descriptor.auth),
		capabilities: [...new Set(declared)] as readonly IntegrationCapabilityId[],
		operations,
		webhooks: false,
		polling: false
	});
}

function toManifestAuth(auth: DescriptorAuth): IntegrationAuth {
	if (auth.type === 'api-key') return { type: 'api-key', fields: auth.fields };
	if (auth.type === 'oauth2-authorization-code') {
		return { type: 'oauth2', flow: 'authorization-code', scopes: auth.scopes, fields: [] };
	}
	return {
		type: 'oauth2',
		flow: 'client-credentials',
		scopes: auth.scope ? auth.scope.split(/\s+/).filter(Boolean) : [],
		fields: credentialFieldsOf(auth)
	};
}

function assertCapability(
	integrationId: string,
	operation: DescriptorOperation
): IntegrationCapabilityId {
	if (!isIntegrationCapability(operation.capability)) {
		throw new Error(
			`Integration "${integrationId}" operation "${operation.id}" declares unknown capability "${operation.capability}".`
		);
	}
	return operation.capability;
}

/**
 * Every path placeholder must be a required input property, so a request can never be built with a
 * hole in its URL. When an operation declares no input at all, one is synthesized from the
 * placeholders -- an operation still has to carry a schema, because dynamic callers enumerate it as
 * a tool definition.
 */
function normalizeInput(integrationId: string, operation: DescriptorOperation): JsonSchema {
	const placeholders = pathPlaceholders(operation.request.path);
	if (!operation.input) {
		return {
			type: 'object',
			additionalProperties: false,
			required: placeholders,
			properties: Object.fromEntries(placeholders.map((name) => [name, { type: 'string' }]))
		};
	}

	const required = new Set(
		Array.isArray(operation.input.required) ? (operation.input.required as string[]) : []
	);
	for (const placeholder of placeholders) {
		if (!required.has(placeholder)) {
			throw new Error(
				`Integration "${integrationId}" operation "${operation.id}" uses {${placeholder}} in its path but does not require it in its input schema.`
			);
		}
	}
	return operation.input;
}
