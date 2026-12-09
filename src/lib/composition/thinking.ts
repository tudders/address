// Where thinking meets integrations. The brain runs on the owner's own model key (purpose principle
// 6), and that key is an `integrations` connection; this is the one place the two modules are
// assembled. The chat turn, the settings page, and `/api/thinking/**` all get thinking from here.

import {
	createConnectionRepository,
	createCredentialVault,
	createProviderLoader,
	executeOperation,
	type IntegrationDependencies
} from '$lib/modules/integrations/server';
import {
	createThinking,
	type OpenRouterConnections,
	type Thinking
} from '$lib/modules/thinking/server';

export function thinkingFor(env: Env): Thinking {
	return createThinking(env, {
		connections: openRouterConnections(env),
		rehearseWithoutKey: env.APP_ENV !== 'production'
	});
}

/**
 * The integrations runtime, composed without an execution recorder on purpose. Every model call is
 * already recorded, with its tokens and cost, in the agent's `ThinkingLedger`; recording it again as
 * a D1 row would put one write per thought on the shared directory database, which is the ceiling
 * the ledger exists to avoid.
 *
 * The provider loader reads the app's settings from `env`, so the OpenRouter provider routes through
 * Cloudflare AI Gateway when `CF_ACCOUNT_ID`, `AI_GATEWAY_ID`, and `AI_GATEWAY_TOKEN` are set.
 */
function openRouterConnections(env: Env): OpenRouterConnections {
	const repository = createConnectionRepository(env.DB);
	const secrets = env as unknown as Record<string, string | undefined>;
	let vault: ReturnType<typeof createCredentialVault> | undefined;

	const deps: IntegrationDependencies = {
		connections: repository,
		// Read lazily, as `createIntegrations` does: finding a connection needs no key, and a missing
		// key surfaces as an authentication failure on the call itself.
		get credentials() {
			if (!env.INTEGRATION_CREDENTIAL_KEY) {
				throw new Error('INTEGRATION_CREDENTIAL_KEY is not set.');
			}
			return (vault ??= createCredentialVault(env.DB, { key: env.INTEGRATION_CREDENTIAL_KEY }));
		},
		loadProvider: createProviderLoader((key) => secrets[key])
	};

	return {
		async find(organizationId) {
			const connections = await repository.listByOrganisation(organizationId);
			const active = connections.find(
				(connection) => connection.providerId === 'openrouter' && connection.status === 'active'
			);
			return active?.id ?? null;
		},
		converse: ({
			organizationId,
			connectionId,
			model,
			messages,
			maxTokens,
			requestId,
			trace,
			price,
			signal
		}) =>
			executeOperation(deps, {
				organizationId,
				connectionId,
				operationId: 'chat.converse',
				input: { model, messages, maxTokens, trace, price },
				idempotencyKey: requestId,
				signal
			})
	};
}
