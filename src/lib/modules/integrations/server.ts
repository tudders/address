// Server-only surface: the execution runtime, the connection lifecycle, and provider loading.
// Never export credentials or vendor clients from here.

import {
	completeAuthorization,
	type CompleteAuthorizationInput
} from './application/complete-authorization';
import {
	connectIntegration,
	type ConnectIntegrationInput
} from './application/connect-integration';
import { createConnectionRepository } from './adapters/d1/connection-repository';
import { createCredentialVault } from './adapters/d1/credential-vault';
import { createExecutionRecorder } from './adapters/d1/execution-recorder';
import { createOAuthStateStore } from './adapters/d1/oauth-state-store';
import { createProviderLoader } from './adapters/provider-loader';
import { executeOperation, type ExecuteOperationInput } from './application/execute-operation';
import { listAvailableOperations } from './application/list-available-operations';
import { listConnections } from './application/list-connections';
import { markRefreshDue, type MarkRefreshDueInput } from './application/mark-refresh-due';
import {
	startAuthorization,
	type StartAuthorizationInput
} from './application/start-authorization';
import {
	reconnectIntegration,
	type ReconnectIntegrationInput
} from './application/reconnect-integration';
import { revokeConnection, type RevokeConnectionInput } from './application/revoke-connection';
import { testConnection, type TestConnectionInput } from './application/test-connection';
import type { IntegrationDependencies } from './application/dependencies';
import type { ListAvailableOperationsInput } from './application/list-available-operations';

export { executeOperation, type ExecuteOperationInput } from './application/execute-operation';
export {
	executeSealed,
	providerOfSealed,
	sealConnection,
	type SealConnectionInput,
	type SealedDependencies
} from './application/sealed-connection';
export {
	integrationManifestsFor,
	providersWith,
	testProvidersEnabled
} from './adapters/integration-catalog';
export type {
	Citation,
	ConverseInput,
	ConverseMessage,
	ConverseOutput,
	ConverseRole,
	ConverseTool,
	Effort,
	ListedModel,
	ModelsListOutput,
	ToolCall,
	ToolChoice
} from './domain/ai-generate';
export { EFFORTS, checkConversation } from './domain/ai-generate';
export {
	listAvailableOperations,
	type AvailableOperation,
	type ListAvailableOperationsInput
} from './application/list-available-operations';
export {
	connectIntegration,
	type ConnectIntegrationInput
} from './application/connect-integration';
export {
	reconnectIntegration,
	type ReconnectIntegrationInput
} from './application/reconnect-integration';
export { revokeConnection, type RevokeConnectionInput } from './application/revoke-connection';
export { testConnection, type TestConnectionInput } from './application/test-connection';
export { listConnections, type ListConnectionsInput } from './application/list-connections';
export { markRefreshDue, type MarkRefreshDueInput } from './application/mark-refresh-due';
export {
	createLanguageModel,
	type LanguageModelBinding
} from './application/capabilities/language-model';
export { IntegrationExecutionError } from './application/errors';
export { assertProviderContract, validateProviderContract } from './application/provider-contract';
export type { IntegrationDependencies } from './application/dependencies';

export {
	createProviderLoader,
	loadIntegrationProvider,
	oauthSecretKeys,
	type RegisteredIntegrationId
} from './adapters/provider-loader';
export {
	startAuthorization,
	type StartAuthorizationInput
} from './application/start-authorization';
export {
	completeAuthorization,
	type CompleteAuthorizationInput,
	type CompletedAuthorization
} from './application/complete-authorization';
export {
	needsRefresh,
	refreshCredentials,
	type RefreshOutcome
} from './application/refresh-credentials';
export { callbackUrl } from './domain/callback-url';
export { createOAuthStateStore } from './adapters/d1/oauth-state-store';
export type { OAuthStateStore, OAuthAuthorizationState } from './ports/oauth-state-store';
export type { OAuthClient, OAuthTokens, AuthorizationRequest } from './ports/oauth-client';
export { createConnectionRepository } from './adapters/d1/connection-repository';
export { createCredentialVault, type CredentialVaultConfig } from './adapters/d1/credential-vault';
export { createExecutionRecorder } from './adapters/d1/execution-recorder';
export { createInMemoryConnectionRepository } from './adapters/in-memory/connection-repository';
export { createInMemoryCredentialVault } from './adapters/in-memory/credential-vault';
export { createInMemoryExecutionRecorder } from './adapters/in-memory/execution-recorder';

export type {
	ConnectionRepository,
	ConnectionStatusPatch,
	IntegrationConnection,
	IntegrationConnectionStatus
} from './ports/connection-repository';
export type { CredentialVault, SealedCredential } from './ports/credential-vault';
export type {
	ExecutionRecorder,
	ExecutionRecord,
	ExecutionOutcome
} from './ports/execution-recorder';
export type { LanguageModel, GenerationInput, GenerationResult } from './ports/language-model';
export type {
	AppSettingReader,
	IntegrationProvider,
	IntegrationExecutionContext,
	IntegrationOperationHandler,
	IntegrationProviderLoader
} from './ports/integration-provider';
export type {
	IntegrationJob,
	IntegrationJobDispatcher,
	IntegrationJobReceipt
} from './ports/integration-job';
export type { IntegrationResult, IntegrationFailure } from './domain/integration-result';

/**
 * The composition root for integrations. Routes and background entry points build this once per
 * request and name a use case; they never construct an adapter, resolve a credential, or touch a
 * provider.
 *
 * The credential key is read lazily and deliberately: listing connections and browsing the provider
 * catalog must work on a fresh clone before anyone has set a secret. Only the operations that
 * actually handle credentials -- connect, reconnect, test, execute -- require it.
 */
export function createIntegrations(env: Env) {
	let credentials: ReturnType<typeof createCredentialVault> | undefined;

	// The app's per-vendor OAuth registrations are read from the environment by key name, the way
	// billing reads its price ids: a new integration adds keys to `.dev.vars` and to `src/env.d.ts`,
	// and needs no change here.
	const secrets = env as unknown as Record<string, string | undefined>;

	const deps: IntegrationDependencies = {
		connections: createConnectionRepository(env.DB),
		get credentials() {
			return (credentials ??= createCredentialVault(env.DB, { key: credentialKey(env) }));
		},
		loadProvider: createProviderLoader((key) => secrets[key]),
		executions: createExecutionRecorder(env.DB),
		oauthStates: createOAuthStateStore(env.DB)
	};

	return {
		/**
		 * Step one of an OAuth redirect connection: returns the vendor URL to send the tenant to,
		 * after recording single-use state bound to this tenant, user, and provider.
		 */
		startAuthorization: (input: StartAuthorizationInput) => startAuthorization(deps, input),

		/** Step two: verifies the state, exchanges the code, and stores the connection. */
		completeAuthorization: (input: CompleteAuthorizationInput) =>
			completeAuthorization(deps, input),

		/** Runs one operation through a connection. Returns a normalized result; never throws. */
		execute: (input: ExecuteOperationInput) => executeOperation(deps, input),

		/** Enumerates the operations a tenant's active connections can run, with their schemas. */
		listAvailableOperations: (input: ListAvailableOperationsInput) =>
			listAvailableOperations(deps, input),

		/** Every connection the tenant owns, in a shape safe to send to a page. */
		listConnections: (organizationId: string) => listConnections(deps, { organizationId }),

		/** Verifies credentials with the provider, then stores the connection. */
		connect: (input: ConnectIntegrationInput) => connectIntegration(deps, input),

		/** Replaces the credentials behind an existing connection and reactivates it. */
		reconnect: (input: ReconnectIntegrationInput) => reconnectIntegration(deps, input),

		/** Asks the provider whether a stored connection still works and records the answer. */
		test: (input: TestConnectionInput) => testConnection(deps, input),

		/** Destroys the credentials and marks the connection revoked. Idempotent. */
		revoke: (input: RevokeConnectionInput) => revokeConnection(deps, input),

		/**
		 * Brings the token refresh forward to now, so the next execution renews it. A diagnostic
		 * affordance: it makes the refresh path observable without waiting out a vendor's expiry.
		 */
		markRefreshDue: (input: MarkRefreshDueInput) => markRefreshDue(deps, input)
	};
}

export type Integrations = ReturnType<typeof createIntegrations>;

function credentialKey(env: Env): string {
	if (!env.INTEGRATION_CREDENTIAL_KEY) {
		throw new Error(
			'INTEGRATION_CREDENTIAL_KEY is required to store tenant credentials. Generate one with `bun run integration:key`.'
		);
	}
	return env.INTEGRATION_CREDENTIAL_KEY;
}
