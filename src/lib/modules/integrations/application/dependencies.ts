import type { IntegrationProvider } from '../ports/integration-provider';
import type { ConnectionRepository } from '../ports/connection-repository';
import type { CredentialVault } from '../ports/credential-vault';
import type { ExecutionRecorder } from '../ports/execution-recorder';
import type { OAuthStateStore } from '../ports/oauth-state-store';

// Every use case takes this as its first argument. Adapters are injected, never imported: the
// executor never imports the generated provider registry directly, so `loadProvider` is supplied in
// composition (server.ts wires it to the real loader; tests pass a fake).
export interface IntegrationDependencies {
	readonly connections: ConnectionRepository;
	readonly credentials: CredentialVault;
	readonly loadProvider: (providerId: string) => Promise<IntegrationProvider>;
	/** Optional: omit to run without execution metadata, supply an adapter to record every attempt. */
	readonly executions?: ExecutionRecorder;
	/**
	 * Required only for the OAuth authorization-code flow: it holds the in-flight state binding a
	 * callback to the tenant who started it. A deployment with no redirect-based providers never
	 * needs one, so the authorize and callback use cases fail cleanly instead of the whole module
	 * demanding it.
	 */
	readonly oauthStates?: OAuthStateStore;
}
