// Model keys over JSON (`/api/integrations/model-keys`, `/api/integrations/model-providers`): how a
// phone-only admin connects, lists, tests, and revokes the key an agent thinks on (Q12.1). A model
// key is an integrations connection to a provider that declares `ai.generate`; the connection
// lifecycle is that module's own use cases, and nothing here sees a credential after handing the
// submitted fields to `connect`. Revoking also tells the organisation's agents, exactly as the web
// Integrations page does (`rekeyAgents`). Clients build against docs/neon/expo-client.md
// ("Model keys").
//
// Only providers that take a key typed into a form: one that needs a browser redirect (OAuth
// authorization code) cannot be completed from a JSON body, so it is not offered here.

import { roleHasPermission } from '$lib/modules/auth/server';
import {
	isDirectCredentialAuth,
	requiredCredentialFields,
	type ConnectionSummary,
	type IntegrationManifest
} from '$lib/modules/integrations/client';
import {
	createIntegrations,
	integrationManifestsFor,
	type IntegrationFailure,
	type Integrations
} from '$lib/modules/integrations/server';
import { ApiRefusal, envOf, respondWith } from './json-api';
import { thinksWith } from './thinking';

export function respond(work: () => Promise<Response>): Promise<Response> {
	return respondWith('model keys api', () => null, work);
}

export interface KeyHolder {
	readonly env: Env;
	readonly integrations: Integrations;
	readonly organizationId: string;
	readonly userId: string;
	/** The providers a model key can be connected to here, by id. */
	readonly providers: ReadonlyMap<string, IntegrationManifest>;
}

/** Every model-key endpoint acts for a signed-in member, on their active organisation. */
export function keyHolderOf(platform: App.Platform | undefined, locals: App.Locals): KeyHolder {
	const env = envOf(platform);
	if (!locals.user) throw new ApiRefusal(401, 'unauthenticated', 'Sign in to see model keys.');
	const organizationId = locals.session?.activeOrganizationId;
	if (!organizationId) {
		throw new ApiRefusal(403, 'no_organisation', 'Choose an organisation first.');
	}
	return {
		env,
		integrations: createIntegrations(env),
		organizationId,
		userId: locals.user.id,
		providers: new Map(modelProviders(env).map((manifest) => [manifest.id, manifest]))
	};
}

/**
 * The providers of models that take a key: those declaring `ai.generate` whose credentials are typed
 * in (an API key; OAuth client credentials too). Read with the app's settings, so the E2E run's test
 * providers are here and nowhere else.
 */
export function modelProviders(env: Env): readonly IntegrationManifest[] {
	const settings = env as unknown as Record<string, string | undefined>;
	return integrationManifestsFor((key) => settings[key]).filter(
		(manifest) =>
			manifest.capabilities.includes(thinksWith) && isDirectCredentialAuth(manifest.auth)
	);
}

export function providerView(manifest: IntegrationManifest) {
	return {
		id: manifest.id,
		name: manifest.displayName,
		fields: [...requiredCredentialFields(manifest.auth)]
	};
}

type ConnectionAction = 'create' | 'read' | 'update' | 'revoke';

/** Reading keys is any member's (`connection: read`); connecting, testing, and revoking an admin's. */
export async function requireConnectionPermission(
	locals: App.Locals,
	action: ConnectionAction
): Promise<void> {
	const role = await locals.organisationRole();
	if (!role || !roleHasPermission(role, { connection: [action] })) {
		throw new ApiRefusal(403, 'forbidden', 'Only an organisation admin can change model keys.');
	}
}

/** A key on the wire: never its credential, its credential ref, or the organisation's id. */
export function modelKeyView(
	summary: Pick<
		ConnectionSummary,
		'id' | 'providerId' | 'displayName' | 'status' | 'createdAt' | 'updatedAt'
	>,
	holder: KeyHolder
) {
	return {
		connectionId: summary.id,
		provider: summary.providerId,
		providerName: holder.providers.get(summary.providerId)?.displayName ?? summary.providerId,
		label: summary.displayName,
		status: summary.status,
		createdAt: summary.createdAt,
		updatedAt: summary.updatedAt
	};
}

/** The organisation's model keys, revoked ones included; newest first. */
export async function modelKeysOf(holder: KeyHolder): Promise<readonly ConnectionSummary[]> {
	const connections = await holder.integrations.listConnections(holder.organizationId);
	return connections.filter((connection) => holder.providers.has(connection.providerId));
}

/** One of the organisation's model keys. Another organisation's, or not a model key, is not found. */
export async function modelKeyOf(holder: KeyHolder, connectionId: string) {
	const key = (await modelKeysOf(holder)).find((connection) => connection.id === connectionId);
	if (!key) throw new ApiRefusal(404, 'not_found', 'No model key with that id here.');
	return key;
}

/** An integrations failure, in this API's words: the message is the module's, written for a person. */
export function refusalOf(failure: IntegrationFailure): ApiRefusal {
	if (failure.code === 'invalid-request')
		return new ApiRefusal(400, 'invalid_key', failure.message);
	if (failure.code === 'authentication')
		return new ApiRefusal(400, 'key_rejected', failure.message);
	return new ApiRefusal(
		503,
		'provider_unavailable',
		failure.message || 'The provider could not be reached just now. Try again.'
	);
}
