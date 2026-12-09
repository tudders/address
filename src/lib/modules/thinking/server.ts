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
export type { PromptScreen } from './ports/prompt-screen';
export { usageRules } from './application/usage-report';

export interface ThinkingWiring {
	/** The organisation's OpenRouter connections, supplied by composition from `integrations`. */
	readonly connections: OpenRouterConnections;
	/**
	 * Outside production: an organisation with no key gets rehearsal answers (no model called) so
	 * the whole flow can be run and seen. Never set in production.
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
	const rehearsal = wiring.rehearseWithoutKey ? withRehearsal(real) : null;

	const deps: ThinkingDependencies = {
		catalogue: createOpenRouterCatalogue(),
		gateway: rehearsal ?? real,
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
			const [view, rehearsing] = await Promise.all([
				viewSettings(deps, scope),
				rehearsal ? rehearsal.rehearsing(scope.organizationId) : false
			]);
			// While rehearsing, "connected" means the rehearsal stands in; say which it is.
			return { ...view, keyConnected: view.keyConnected && !rehearsing, rehearsal: rehearsing };
		},
		changeSettings: (input: ChangeSettingsInput) => changeSettings(deps, input),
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
