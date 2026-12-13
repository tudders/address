import type { IntegrationManifest } from '../domain/integration-manifest';
import type { IntegrationResult } from '../domain/integration-result';
import type { OAuthClient } from './oauth-client';

export type IntegrationExecutionContext = {
	organizationId: string;
	connectionId: string;
	credentials: Readonly<Record<string, string>>;
	signal?: AbortSignal;
	/**
	 * Present only for an operation that declares `streams`, when the caller asked. The handler
	 * calls it with each piece of that field as it arrives, then returns the whole output as usual.
	 * What it passes here is provisional: the executor fails the call if the whole differs.
	 */
	onPartial?: (delta: string) => void;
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

/**
 * Reads one of the app's own settings (a Worker var or secret) by name, for a provider whose
 * transport the app configures, e.g. routing a vendor's API through a gateway. Never a tenant's
 * credentials: those arrive per call in the execution context.
 */
export type AppSettingReader = (key: string) => string | undefined;

export type IntegrationProviderModule = {
	createProvider(settings?: AppSettingReader): IntegrationProvider;
};

export type IntegrationProviderLoader = () => Promise<IntegrationProviderModule>;
