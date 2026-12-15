// Where thinking meets integrations. The brain runs on a key the agent's owner chose for it
// (purpose principle 6), and that key is an `integrations` connection; this is the one place the two
// modules are assembled. The chat turn, the settings page, and `/api/thinking/**` all get thinking
// from here.

import { agentRules } from '$lib/modules/agents/client';
import { createAgents } from '$lib/modules/agents/server';
import {
	createConnectionRepository,
	createCredentialVault,
	createProviderLoader,
	executeSealed,
	providerOfSealed,
	providersWith,
	sealConnection,
	type ConnectionRepository,
	type CredentialVault
} from '$lib/modules/integrations/server';
import {
	createThinking,
	type AgentKey,
	type KeyCatalogue,
	type LedgerScope,
	type ModelConnections,
	type Thinking
} from '$lib/modules/thinking/server';

/**
 * What a connection's provider must declare for an agent to think on it. Any provider that does is a
 * model key: which one is the owner's choice of connection, never this file's (models stage 1).
 */
export const thinksWith = 'ai.generate';

export function thinkingFor(env: Env): Thinking {
	const keys = modelKeys(env);
	const rehearse = rehearsesWithoutKey(env);
	return createThinking(env, {
		connections: keys.connections,
		keys: keys.catalogue,
		rehearseWithoutKey: rehearse,
		rehearsalPaceMs: rehearse ? rehearsalPaceMs(env) : 0
	});
}

/**
 * Whether an agent with no key is answered by the fake model: only in the E2E run
 * (`preview:e2e` sets `APP_ENV=test`). Anywhere else, `bun run preview` included, an agent with no
 * key does not think, and says so: a simulated reply in a real run looks like work that was never
 * done (Sam, 2026-12-14). It used to be every environment but production.
 */
export function rehearsesWithoutKey(env: { readonly APP_ENV?: string }): boolean {
	return env.APP_ENV === 'test';
}

/** The longest the fake model waits between words, however the var is set. */
const paceMaxMs = 1_000;

/**
 * `REHEARSAL_STREAM_MS`: how long the fake model waits between words, so the E2E run can see a
 * reply arrive (agents stage 8; `preview:e2e` sets 40). Outside production only, and 0 unless set.
 * A var the Worker is started with, not a binding or a secret.
 */
export function rehearsalPaceMs(env: { readonly APP_ENV?: string }): number {
	if (env.APP_ENV === 'production') return 0;
	const raw = (env as { readonly REHEARSAL_STREAM_MS?: unknown }).REHEARSAL_STREAM_MS;
	const ms = Number(typeof raw === 'string' || typeof raw === 'number' ? raw : 0);
	return Number.isFinite(ms) && ms > 0 ? Math.min(Math.round(ms), paceMaxMs) : 0;
}

/**
 * The integrations side of an agent's key. Choosing a key reads and seals the connection once; a
 * model call opens the seal its ledger handed over and reads nothing (agents stage 5). No execution
 * recorder either: every model call is already recorded, with its tokens and cost, in the agent's
 * `ThinkingLedger`.
 *
 * The provider loader reads the app's settings from `env`, so a provider can route through its own
 * transport settings (an AI Gateway, for one) when they are set. The same settings decide which
 * providers exist: the test model providers only when `APP_ENV` is `test`.
 */
function modelKeys(env: Env): ModelKeys {
	const secrets = env as unknown as Record<string, string | undefined>;
	const settings = (key: string) => secrets[key];
	let vault: ReturnType<typeof createCredentialVault> | undefined;
	return modelKeysFrom({
		repository: createConnectionRepository(env.DB),
		// Read lazily, as `createIntegrations` does: listing keys needs no secret, and a missing one
		// surfaces as an authentication failure on the call itself.
		vault: () => {
			if (!env.INTEGRATION_CREDENTIAL_KEY) {
				throw new Error('INTEGRATION_CREDENTIAL_KEY is not set.');
			}
			return (vault ??= createCredentialVault(env.DB, { key: env.INTEGRATION_CREDENTIAL_KEY }));
		},
		loadProvider: createProviderLoader(settings),
		providers: providersWith(thinksWith, settings)
	});
}

export interface ModelKeys {
	readonly connections: ModelConnections;
	readonly catalogue: KeyCatalogue;
}

/**
 * The same wiring from its parts, so a test can run a real model call end to end (sealing, the
 * integrations executor, a real provider plug-in) against a recorded response, with in-memory
 * connections and vault and no network (agents stage 6). `providers` defaults to the providers that
 * declare `ai.generate` outside a test run.
 */
export function modelKeysFrom(parts: {
	readonly repository: ConnectionRepository;
	readonly vault: () => CredentialVault;
	readonly loadProvider: ReturnType<typeof createProviderLoader>;
	readonly providers?: readonly string[];
}): ModelKeys {
	const { repository, vault: vaultOf, loadProvider } = parts;
	const providers = new Set(parts.providers ?? providersWith(thinksWith));
	// Opened lazily, per call: a missing credential key is a failed call, not a failed wiring.
	const run = {
		open: (material: Parameters<CredentialVault['open']>[0]) => vaultOf().open(material),
		loadProvider
	};
	return {
		catalogue: {
			async list(organizationId) {
				const connections = await repository.listByOrganisation(organizationId);
				return connections
					.filter((c) => providers.has(c.providerId) && c.status === 'active' && !c.refreshAfter)
					.map((c) => ({ connectionId: c.id, label: c.displayName }));
			},
			async seal(organizationId, connectionId) {
				const sealed = await sealConnection(
					{
						connections: repository,
						get credentials() {
							return vaultOf();
						}
					},
					{ organizationId, connectionId }
				);
				if (!sealed || !providers.has(sealed.connection.providerId)) return null;
				return { connectionId, label: sealed.connection.displayName, sealed: sealed.sealed };
			}
		},
		connections: {
			converse: ({
				organizationId,
				sealed,
				model,
				messages,
				tools,
				toolChoice,
				webSearch,
				maxTokens,
				reasoning,
				requestId,
				trace,
				price,
				signal,
				onPartial
			}) =>
				executeSealed(run, sealed, {
					organizationId,
					operationId: 'chat.converse',
					// Recall R2: the messages carry a loop's calls and `tool` answers as `chat.converse`
					// takes them; tools, the step's choice, and web search go down only when given.
					input: {
						model,
						messages,
						...(tools && tools.length > 0 ? { tools } : {}),
						...(toolChoice ? { toolChoice } : {}),
						...(webSearch ? { webSearch } : {}),
						maxTokens,
						...(reasoning ? { reasoning } : {}),
						trace,
						price
					},
					idempotencyKey: requestId,
					signal,
					// `chat.converse` declares `streams: 'text'`: with a listener, the executor streams the
					// reply and still validates the whole (agents stage 8).
					onPartial
				}),
			async listModels({ organizationId, sealed, signal }) {
				const listed = await executeSealed(run, sealed, {
					organizationId,
					operationId: 'models.list',
					input: {},
					signal
				});
				if (!listed.ok) return listed;
				// Read from the seal, not the agent: the list belongs to the connection's provider, and
				// two agents on one key share it.
				const provider = providerOfSealed(sealed);
				if (!provider) {
					return {
						ok: false,
						error: {
							code: 'invalid-request',
							message: 'The key does not say which provider it is for.',
							retryable: false
						}
					};
				}
				return { ok: true, value: listed.value, provider };
			}
		}
	};
}

/**
 * Tells every agent of the organisation that a connection changed: reconnected (they take its new
 * seal) or revoked (they drop it). Agents on another key, and ledgers never written, change nothing.
 *
 * A fan-out, bounded by the agent cap (`agentRules.perOrganisation`, five): one directory page and
 * one call per agent, on a rare owner action. `scale.md` records it as a ceiling; it moves to a
 * Queue when the cap rises. Throws when an agent could not be told, so the caller can say so and the
 * owner can repeat the change.
 */
export async function rekeyAgents(
	env: Env,
	organizationId: string,
	connectionId: string,
	change: 'reconnected' | 'revoked'
): Promise<number> {
	const keys = modelKeys(env).catalogue;
	const key: AgentKey | null =
		change === 'revoked' ? null : await keys.seal(organizationId, connectionId);
	const agents = await createAgents(env).list(organizationId, null, agentRules.perOrganisation);
	const scopes: LedgerScope[] = agents.items.map((listing) => ({
		organizationId,
		agent: { id: listing.agentId, name: listing.name, jurisdiction: listing.jurisdiction }
	}));
	// A revoked key's kept model list goes with it; a reconnected one keeps its list until it is
	// refreshed (thinking's `rekey`).
	return thinkingFor(env).rekey(scopes, connectionId, key);
}
