import type { IntegrationManifest } from '../domain/integration-manifest';
import type { IntegrationResult } from '../domain/integration-result';
import type { OAuthClient } from './oauth-client';

export type IntegrationExecutionContext = {
	organizationId: string;
	connectionId: string;
	credentials: Readonly<Record<string, string>>;
	signal?: AbortSignal;
};

export type IntegrationOperationHandler = (
	context: IntegrationExecutionContext,
	input: unknown
) => Promise<IntegrationResult<unknown>>;

export type IntegrationWebhook = {
	verify(request: Request, secret: string): Promise<boolean>;
	parse(request: Request): Promise<readonly unknown[]>;
};

export type IntegrationProvider = {
	manifest: IntegrationManifest;
	testConnection(context: IntegrationExecutionContext): Promise<IntegrationResult<void>>;
	/** One handler per operation id declared in the manifest. */
	operations: Record<string, IntegrationOperationHandler>;
	webhook?: IntegrationWebhook;
	/**
	 * Present exactly when the manifest declares the `authorization-code` flow. The lifecycle uses it
	 * to send a tenant to the vendor, exchange the code the callback receives, and refresh an
	 * expiring token; the provider never stores anything itself.
	 */
	oauth?: OAuthClient;
};

export type IntegrationProviderModule = {
	createProvider(): IntegrationProvider;
};

export type IntegrationProviderLoader = () => Promise<IntegrationProviderModule>;
