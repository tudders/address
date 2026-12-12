// The only server entry point for thinking. Routes and composition import this and nothing deeper.

import { createLedgers } from './adapters/cloudflare/ledgers';
import { createHeuristicScreen } from './adapters/in-memory/prompt-screen';
import { withRehearsal } from './adapters/in-memory/rehearsal';
import { createOpenRouterCatalogue } from './adapters/openrouter/catalogue';
import {
	createOpenRouterGateway,
	type OpenRouterConnections
} from './adapters/openrouter/model-gateway';
import { createWorkersAiScreen, layered } from './adapters/workers-ai/prompt-screen';
import type { ThinkingDependencies } from './application/dependencies';
import {
	changeSettings,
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
import type { AgentKey } from './domain/routing';
import type { KeyCatalogue } from './ports/key-catalogue';
import type { PromptScreen } from './ports/prompt-screen';

export {
	InvalidSettingsError,
	InvalidThoughtError,
	LedgerUnavailableError,
	ThinkingError,
	statusOf
} from './domain/errors';
export type { AgentRef, LedgerScope } from './domain/agent';
export type { ChangeSettingsInput, RouteView, SettingsView } from './application/settings';
export type { ThinkInput, Thought } from './application/think';
export type {
	AgentOverview,
	BudgetView,
	OverviewView,
	UsageView
} from './application/usage-report';
export type { OpenRouterConnections } from './adapters/openrouter/model-gateway';
export type { AgentKey, KeyChoice } from './domain/routing';
export type { KeyCatalogue, KeyOption } from './ports/key-catalogue';
export type { PromptScreen } from './ports/prompt-screen';
export { usageRules } from './application/usage-report';

export interface ThinkingWiring {
	/** Runs a sealed OpenRouter connection, supplied by composition from `integrations`. */
	readonly connections: OpenRouterConnections;
	/** The organisation's keys, and sealing one for an agent; from `integrations`. */
	readonly keys: KeyCatalogue;
	/**
	 * Outside production: an agent with no key gets rehearsal answers (no model called) so the whole
	 * flow can be run and seen. Never set in production.
	 */
	readonly rehearseWithoutKey: boolean;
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
	const real = createOpenRouterGateway(wiring.connections);
	const deps: ThinkingDependencies = {
		catalogue: createOpenRouterCatalogue(),
		gateway: wiring.rehearseWithoutKey ? withRehearsal(real) : real,
		keys: wiring.keys,
		rehearsal: wiring.rehearseWithoutKey,
		ledger,
		settings,
		rollup,
		screen: screenFor(env),
		now: () => new Date(),
		newBoundary: () => crypto.randomUUID().slice(0, 8)
	};

	return {
		/** Screen, route, reserve, call, record. Returns the reply or the reason there is none. */
		think: (input: ThinkInput): Promise<Thought> => think(deps, input),
		viewSettings: async (scope: LedgerScope): Promise<SettingsView & { rehearsal: boolean }> => {
			const view = await viewSettings(deps, scope);
			// Without a key of its own, an agent rehearses outside production; say which it is.
			return { ...view, rehearsal: deps.rehearsal && !view.keyConnected };
		},
		changeSettings: (input: ChangeSettingsInput) => changeSettings(deps, input),
		/**
		 * A connection changed: `key` is its new seal, or null when it was revoked. Every agent named
		 * here whose key is that connection takes the change; the rest change nothing. Returns how
		 * many changed. Throws when a ledger could not be reached, so the caller can report it and
		 * the owner can repeat the change.
		 */
		rekey: async (
			scopes: readonly LedgerScope[],
			connectionId: string,
			key: AgentKey | null
		): Promise<number> => {
			const changed = await Promise.all(
				scopes.map((scope) => deps.ledger.rekey(scope, connectionId, key))
			);
			return changed.filter(Boolean).length;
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

export type Thinking = ReturnType<typeof createThinking>;
