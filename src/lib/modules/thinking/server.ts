// The only server entry point for thinking. Routes and composition import this and nothing deeper.

import { createLedgers } from './adapters/cloudflare/ledgers';
import { createKvModelCatalogue, type ModelListStore } from './adapters/cloudflare/model-catalogue';
import type { ModelConnections } from './adapters/connection/connections';
import { createConnectionGateway } from './adapters/connection/model-gateway';
import { modelsFromListing } from './adapters/connection/model-list';
import { createInMemoryLedger, type InMemoryLedger } from './adapters/in-memory/ledger';
import {
	createInMemoryCatalogue,
	createMemoryListStore
} from './adapters/in-memory/model-catalogue';
import { createHeuristicScreen } from './adapters/in-memory/prompt-screen';
import { withRehearsal } from './adapters/in-memory/rehearsal';
import { rehearsalModels } from './adapters/in-memory/rehearsal-models';
import { createWorkersAiScreen, layered } from './adapters/workers-ai/prompt-screen';
import type { ThinkingDependencies } from './application/dependencies';
import {
	changeSettings,
	refreshModels,
	viewSettings,
	type ChangeSettingsInput,
	type SettingsView
} from './application/settings';
import { think, type ThinkInput, type Thought } from './application/think';
import {
	usageRules,
	viewOverview,
	viewUsage,
	type OverviewView,
	type UsageView
} from './application/usage-report';
import type { LedgerScope } from './domain/agent';
import { isSelectable, type ModelProfile } from './domain/model';
import type { AgentKey } from './domain/routing';
import type { KeyCatalogue } from './ports/key-catalogue';
import type { ModelGateway, ModelRequest } from './ports/model-gateway';
import type { PromptScreen } from './ports/prompt-screen';
import type { ModelCatalogue, ModelList } from './ports/model-catalogue';
import type { SettingsChange } from './ports/settings-store';

export {
	InvalidSettingsError,
	InvalidThoughtError,
	LedgerUnavailableError,
	ThinkingError,
	statusOf
} from './domain/errors';
export type { AgentRef, LedgerScope } from './domain/agent';
export {
	capabilitiesOf,
	fitReasoning,
	isFree,
	isSelectable,
	modelCapabilities,
	modelTiers,
	searchRules,
	tierOf,
	type Citation,
	type ModelCapability,
	type ModelProfile,
	type ModelTier,
	type ReasoningEffort,
	type ThinkingMessage,
	type ToolCall,
	type ToolChoice,
	type ToolDefinition
} from './domain/model';
export type { PromptPart, ToolResultPart } from './domain/prompt';
export type { ModelList } from './ports/model-catalogue';
export type { ModelConnections } from './adapters/connection/connections';
export type { ChangeSettingsInput, RouteView, SettingsView } from './application/settings';
export {
	thinkRules,
	type StepInfo,
	type ThinkInput,
	type Thought,
	type ThoughtMeter,
	type ToolStep
} from './application/think';
export type {
	AgentOverview,
	BudgetView,
	OverviewView,
	UsageView
} from './application/usage-report';
export type { AgentKey, KeyChoice } from './domain/routing';
export type { KeyCatalogue, KeyOption } from './ports/key-catalogue';
export type { PromptScreen } from './ports/prompt-screen';
export { usageRules } from './application/usage-report';

export interface ThinkingWiring {
	/** Runs a sealed model connection (any `ai.generate` provider), supplied by composition. */
	readonly connections: ModelConnections;
	/** The organisation's keys, and sealing one for an agent; from `integrations`. */
	readonly keys: KeyCatalogue;
	/**
	 * Outside production: an agent with no key gets rehearsal answers (no model called) so the whole
	 * flow can be run and seen. Never set in production.
	 */
	readonly rehearseWithoutKey: boolean;
	/**
	 * Milliseconds between the rehearsal model's words (agents stage 8), so a browser test can see a
	 * reply arrive. Read only with `rehearseWithoutKey`; 0 or absent means no delay.
	 */
	readonly rehearsalPaceMs?: number;
}

/**
 * The prompt-injection screen: patterns always, layered under a Workers AI classifier when
 * `PROMPT_SCREEN_MODEL` names one and the `AI` binding exists (it does not in local runs).
 */
function screenFor(env: Env): PromptScreen {
	const heuristic = createHeuristicScreen();
	const model = env.PROMPT_SCREEN_MODEL;
	if (!model || !env.AI) return heuristic;
	const classifier = createWorkersAiScreen(
		env.AI as unknown as Parameters<typeof createWorkersAiScreen>[0],
		{ model }
	);
	return layered(classifier, heuristic);
}

export function createThinking(env: Env, wiring: ThinkingWiring) {
	const { ledger, settings, rollup } = createLedgers(env.THINKING_LEDGER, env.THINKING_ROLLUP);
	const real = createConnectionGateway(wiring.connections);
	// `MODELS_KV` (models stage 1, decision 1). Read through a narrow type until the generated `Env`
	// has it; without the binding every read misses, logs, and asks the provider.
	const store = (env as unknown as { readonly MODELS_KV: ModelListStore }).MODELS_KV;
	return thinkingFrom({
		catalogue: createKvModelCatalogue({ store, connections: wiring.connections }),
		gateway: wiring.rehearseWithoutKey
			? withRehearsal(real, { paceMs: wiring.rehearsalPaceMs })
			: real,
		keys: wiring.keys,
		rehearsal: wiring.rehearseWithoutKey,
		rehearsalModels,
		ledger,
		settings,
		rollup,
		screen: screenFor(env),
		now: () => new Date(),
		newBoundary: () => crypto.randomUUID().slice(0, 8)
	});
}

export interface InMemoryThinkingOptions {
	/**
	 * The integrations side, for running the real gateway against a recorded response. Without it,
	 * only the rehearsal answers (so `rehearsal` must be true for anything to answer).
	 */
	readonly connections?: ModelConnections;
	readonly keys?: KeyCatalogue;
	/** As `rehearseWithoutKey`: an agent with no key is answered by the fake model. */
	readonly rehearsal: boolean;
	/** As `rehearsalPaceMs`: the fake model's delay between words. */
	readonly paceMs?: number;
	readonly now?: () => Date;
	/**
	 * Called after each read of an agent's settings, before the thought reserves: where a test saves
	 * a change "while the thought is under way".
	 */
	readonly afterSettingsRead?: (scope: LedgerScope, ledger: InMemoryLedger) => Promise<void>;
	/**
	 * What every key lists, fixed, for tests. Without it, a key's list is read through
	 * `connections.listModels` (kept in memory, as KV keeps it), or, with no `connections` either,
	 * is the rehearsal list. Models an owner cannot pick are left out, as from a real list.
	 */
	readonly models?: readonly ModelProfile[];
}

/**
 * Thinking with in-memory ledgers and a fixed model list, for other modules' tests (the turns
 * consumer, agents stage 6) and the evaluation script. Never used by the app. `modelCalls` counts
 * every request that reached a gateway, rehearsal included.
 */
export function createInMemoryThinking(options: InMemoryThinkingOptions) {
	const ledger = createInMemoryLedger();
	const now = options.now ?? (() => new Date());
	const modelCalls: ModelRequest[] = [];
	const unkeyed: ModelGateway = {
		complete: async () => ({ ok: false, kind: 'no_key', message: 'No key.', retryable: false })
	};
	const real = options.connections ? createConnectionGateway(options.connections) : unkeyed;
	const routed = options.rehearsal ? withRehearsal(real, { paceMs: options.paceMs }) : real;
	const gateway: ModelGateway = {
		complete: (request) => {
			modelCalls.push(request);
			return routed.complete(request);
		}
	};
	const catalogue: ModelCatalogue =
		options.connections && !options.models
			? createKvModelCatalogue({
					store: createMemoryListStore(),
					connections: options.connections,
					now
				})
			: createInMemoryCatalogue({ models: options.models ?? rehearsalModels, now });
	const thinking = thinkingFrom({
		catalogue,
		gateway,
		keys: options.keys ?? { list: async () => [], seal: async () => null },
		rehearsal: options.rehearsal,
		rehearsalModels,
		ledger,
		settings: {
			read: async (scope) => {
				const read = await ledger.read(scope);
				await options.afterSettingsRead?.(scope, ledger);
				return read;
			},
			key: (scope) => ledger.key(scope),
			write: (scope, change: SettingsChange) => ledger.write(scope, change)
		},
		rollup: ledger.rollup,
		screen: createHeuristicScreen(),
		now,
		newBoundary: () => crypto.randomUUID().slice(0, 8)
	});
	return { ...thinking, ledger, modelCalls };
}

function thinkingFrom(deps: ThinkingDependencies) {
	return {
		/** Screen, route, reserve, call, record. Returns the reply or the reason there is none. */
		think: (input: ThinkInput): Promise<Thought> => think(deps, input),
		viewSettings: async (scope: LedgerScope): Promise<SettingsView & { rehearsal: boolean }> => {
			const view = await viewSettings(deps, scope);
			// Without a key of its own, an agent rehearses outside production; say which it is.
			return { ...view, rehearsal: deps.rehearsal && !view.keyConnected };
		},
		changeSettings: (input: ChangeSettingsInput) => changeSettings(deps, input),
		/** Reads the agent's key's model list from its provider now. Null: no key, or unreadable. */
		refreshModels: (scope: LedgerScope): Promise<ModelList | null> => refreshModels(deps, scope),
		/**
		 * A connection changed: `key` is its new seal, or null when it was revoked. Every agent named
		 * here whose key is that connection takes the change; the rest change nothing. Returns how
		 * many changed. Throws when a ledger could not be reached, so the caller can report it and
		 * the owner can repeat the change.
		 *
		 * A revoked connection's kept model list goes with it. A reconnected one keeps its list: it is
		 * read again when it goes stale or the owner refreshes it, and until then it is what the
		 * agents fall back on if the provider's list cannot be read (models stage 1, contracts.md).
		 */
		rekey: async (
			scopes: readonly LedgerScope[],
			connectionId: string,
			key: AgentKey | null
		): Promise<number> => {
			const changed = await Promise.all(
				scopes.map((scope) => deps.ledger.rekey(scope, connectionId, key))
			);
			if (key === null) await deps.catalogue.forget(connectionId);
			return changed.filter(Boolean).length;
		},
		/**
		 * Whether the agent has a model key, and whether its organisation has any to choose from: the
		 * agent page's banner (models stage 1). Its settings and the key list only, never the model list.
		 */
		keyStatus: async (
			scope: LedgerScope
		): Promise<{ readonly chosen: boolean; readonly connected: boolean }> => {
			const [settings, keys] = await Promise.all([
				deps.settings.read(scope),
				deps.keys.list(scope.organizationId)
			]);
			return { chosen: settings.key !== null, connected: keys.length > 0 };
		},
		/** One agent's usage, from its own ledger. */
		viewUsage: (scope: LedgerScope, days: number = usageRules.defaultDays): Promise<UsageView> =>
			viewUsage(deps, scope, days),
		/** Every agent's usage in the organisation, from its rollup: one read. */
		viewOverview: (
			organizationId: string,
			days: number = usageRules.defaultDays
		): Promise<OverviewView> => viewOverview(deps, organizationId, days)
	};
}

export type Thinking = ReturnType<typeof thinkingFrom>;

/**
 * The models a key's provider lists that an owner can pick, read now through `models.list` (for the
 * evaluation script, which then passes them as `models`). Null when the list cannot be read.
 */
export async function listedModels(
	connections: Pick<ModelConnections, 'listModels'>,
	request: {
		readonly organizationId: string;
		readonly sealed: string;
		readonly signal?: AbortSignal;
	}
): Promise<ModelProfile[] | null> {
	const answer = await connections.listModels(request);
	if (!answer.ok) return null;
	return modelsFromListing(answer.value, answer.provider)?.filter(isSelectable) ?? null;
}
