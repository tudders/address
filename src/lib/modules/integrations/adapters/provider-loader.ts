import { assertProviderContract } from '../application/provider-contract';
import { createDeclarativeProvider } from './declarative/http-provider';
import { findDescriptor } from './declarative/catalog';
import { isProviderAvailable } from './integration-catalog';
import { integrationManifests as codeManifests } from './providers/manifest-registry.generated';
import { providerLoaders } from './providers/provider-registry.generated';
import type { DescriptorAuth } from '../domain/integration-descriptor';
import type { IntegrationProvider, IntegrationProviderLoader } from '../ports/integration-provider';
import type { OAuthAppCredentials } from './declarative/oauth-client';

export type RegisteredIntegrationId = keyof typeof providerLoaders;

/** Reads one named Worker secret. A function, so this file never holds the environment itself. */
export type SecretReader = (key: string) => string | undefined;

/**
 * Resolves a provider id to an implementation, from either source: a code plug-in in the generated
 * registry, or an integration declared in the app's JSON catalog. Code plug-ins win a name clash,
 * because a hand-written provider exists precisely when the declarative format was not enough.
 *
 * `readSecret` supplies the app's OAuth registration for redirect-based providers, one named value
 * at a time and only for the descriptor being loaded. A code plug-in receives it too, for settings
 * of its own transport (OpenRouter reads its AI Gateway route from it). It also says whether this is
 * the E2E run (`APP_ENV=test`), the only place a test-only provider loads.
 */
export function createProviderLoader(readSecret: SecretReader) {
	return async (id: string): Promise<IntegrationProvider> => {
		const loader: IntegrationProviderLoader | undefined =
			providerLoaders[id as RegisteredIntegrationId];
		if (loader) {
			// A test-only provider does not exist outside the E2E run: not loaded, so never connected
			// or run, whatever stored connection or form names it. Checked before its code is imported.
			const listed = codeManifests.find((manifest) => manifest.id === id);
			if (listed && !isProviderAvailable(listed, readSecret)) {
				throw new Error(`Unknown integration provider: ${id}`);
			}
			const provider = (await loader()).createProvider(readSecret);
			assertProviderContract(provider);
			return provider;
		}

		const descriptor = findDescriptor(id);
		if (!descriptor) throw new Error(`Unknown integration provider: ${id}`);

		const provider = createDeclarativeProvider(
			descriptor,
			oauthAppFor(descriptor.auth, readSecret)
		);
		assertProviderContract(provider);
		return provider;
	};
}

/**
 * The app's registration with this vendor, when both secrets are set. Missing secrets yield no OAuth
 * client rather than an exception: the catalog must still render, and every other integration must
 * still work, when one vendor's keys have not been configured yet. The authorize use case turns the
 * absent client into a message naming what to set.
 */
function oauthAppFor(
	auth: DescriptorAuth,
	readSecret: SecretReader
): OAuthAppCredentials | undefined {
	if (auth.type !== 'oauth2-authorization-code') return undefined;

	const clientId = readSecret(auth.clientIdEnv);
	const clientSecret = readSecret(auth.clientSecretEnv);
	return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

/** Names the secrets a redirect-based integration needs, for the "not configured" message. */
export function oauthSecretKeys(providerId: string): readonly string[] {
	const auth = findDescriptor(providerId)?.auth;
	return auth?.type === 'oauth2-authorization-code' ? [auth.clientIdEnv, auth.clientSecretEnv] : [];
}

/**
 * The loader used where no OAuth app registration is available -- provider contract tests, and any
 * caller that only needs manifests and operations.
 */
export const loadIntegrationProvider = createProviderLoader(() => undefined);
