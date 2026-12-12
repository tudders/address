import { admit, budgetRules, defaultDailyBudget } from './budget';
import { fits, worstCaseCost, type ModelId, type ModelProfile } from './model';
import type { MicroUsd } from './money';
import { refusal, type Refusal } from './refusal';
import { fallbackTask, isTaskKind, type TaskKind } from './task';

// Routing: which models think for which task, in order. The first model is the choice; the rest are
// fallbacks, tried in order when one is down or rate-limited, or when the day's remaining budget
// cannot cover it. The recommended policy comes from the catalogue; each agent overrides it per task.

/** An ordered list of models for one task. The first is the choice; the rest are fallbacks. */
export interface TaskRoute {
	readonly task: TaskKind;
	readonly models: readonly ModelId[];
}

/**
 * One agent's thinking settings. Only overrides of the recommendation are stored, so a new agent, or
 * one whose owner never chose, follows the recommendation as it improves.
 */
export interface ThinkingSettings {
	readonly routes: readonly TaskRoute[];
	readonly dailyBudgetMicroUsd: MicroUsd;
}

/**
 * The key an agent thinks on, as its owner sees it: one of the organisation's model connections,
 * chosen for this agent (stage 5). Each agent chooses its own, as it chooses its models.
 */
export interface KeyChoice {
	readonly connectionId: string;
	/** What the owner called the connection, for showing it. */
	readonly label: string;
}

/**
 * The key as the agent's ledger holds it: the choice and the sealed connection. `sealed` is opaque
 * here. It is still encrypted, and only the model gateway, in the Worker, can open it for one call.
 */
export interface AgentKey extends KeyChoice {
	readonly sealed: string;
}

export interface StoredSettings extends ThinkingSettings {
	/** The key this agent thinks on, or null until its owner chooses one. */
	readonly key: KeyChoice | null;
	/** Zero until the owner first saves. Every change, including the key, raises it. */
	readonly version: number;
	readonly updatedAt: Date | null;
	readonly updatedBy: string | null;
}

/** The recommended chain for each task. Must route `reply`, which unrouted kinds borrow. */
export type RoutingPolicy = Readonly<Record<string, readonly ModelId[]>>;

/** Where every agent starts: the recommended routes and a dollar a day. */
export const defaultSettings: StoredSettings = {
	routes: [],
	dailyBudgetMicroUsd: defaultDailyBudget,
	key: null,
	version: 0,
	updatedAt: null,
	updatedBy: null
};

export const routingRules = {
	maxModelsPerRoute: 4,
	maxRoutes: 24,
	maxDailyBudgetMicroUsd: budgetRules.maxDailyMicroUsd
} as const;

function routeIn(routes: readonly TaskRoute[], task: TaskKind): readonly ModelId[] | undefined {
	const found = routes.find((route) => route.task === task);
	return found && found.models.length > 0 ? found.models : undefined;
}

/**
 * The ordered models for a task: the agent's own route, else the recommended one. A kind nobody
 * routes borrows the chat reply route at both levels.
 */
export function chainFor(
	policy: RoutingPolicy,
	settings: ThinkingSettings,
	task: TaskKind
): readonly ModelId[] {
	for (const kind of task === fallbackTask ? [task] : [task, fallbackTask]) {
		const chosen = routeIn(settings.routes, kind) ?? policy[kind];
		if (chosen && chosen.length > 0) return chosen;
	}
	return [];
}

export type SettingsCheck = { ok: true; value: ThinkingSettings } | { ok: false; problem: string };

function isBudget(value: unknown): value is MicroUsd {
	return (
		typeof value === 'number' &&
		Number.isInteger(value) &&
		value >= 0 &&
		value <= routingRules.maxDailyBudgetMicroUsd
	);
}

function checkRoutes(
	routes: readonly TaskRoute[],
	knows: (model: ModelId) => boolean
): string | null {
	if (routes.length > routingRules.maxRoutes) {
		return `An agent can route at most ${routingRules.maxRoutes} tasks.`;
	}
	const seen = new Set<string>();
	for (const route of routes) {
		if (!isTaskKind(route.task)) return `"${route.task}" is not a task kind.`;
		if (seen.has(route.task)) return `The settings route "${route.task}" twice.`;
		seen.add(route.task);
		if (route.models.length === 0) return `Choose at least one model for "${route.task}".`;
		if (route.models.length > routingRules.maxModelsPerRoute) {
			return `"${route.task}" can try at most ${routingRules.maxModelsPerRoute} models.`;
		}
		if (new Set(route.models).size !== route.models.length) {
			return `"${route.task}" lists a model twice.`;
		}
		const unknown = route.models.find((model) => !knows(model));
		if (unknown) return `"${unknown}" is not a model this app can price.`;
	}
	return null;
}

/**
 * Decides whether settings an owner sent can be stored. Models must be ones the catalogue can price,
 * since a model with no price cannot be held to a budget.
 */
export function checkSettings(
	settings: ThinkingSettings,
	knows: (model: ModelId) => boolean
): SettingsCheck {
	if (!isBudget(settings.dailyBudgetMicroUsd)) {
		return { ok: false, problem: 'The daily budget must be between $0 and $1,000.' };
	}
	const problem = checkRoutes(settings.routes, knows);
	if (problem) return { ok: false, problem };

	return {
		ok: true,
		value: {
			routes: settings.routes.map((route) => ({ task: route.task, models: [...route.models] })),
			dailyBudgetMicroUsd: settings.dailyBudgetMicroUsd
		}
	};
}

export interface RouteRequest {
	/** The task's models in order, already looked up in the catalogue. */
	readonly chain: readonly ModelProfile[];
	readonly keyConnected: boolean;
	/** What the agent has spent today plus what its live reservations hold. */
	readonly spent: MicroUsd;
	/** The agent's daily cap. */
	readonly cap: MicroUsd;
	readonly inputTokens: number;
	readonly maxOutputTokens: number;
}

export type Decision =
	| {
			readonly ok: true;
			readonly model: ModelProfile;
			/** The worst-case cost, reserved against the budget until the call settles. */
			readonly estimate: MicroUsd;
			/** What to try next, in order, if this model fails. */
			readonly fallbacks: readonly ModelProfile[];
	  }
	| { readonly ok: false; readonly refusal: Refusal };

/**
 * The routing decision, as a pure function. It picks the first model in the chain that can hold the
 * prompt and whose worst-case cost fits what is left of the agent's budget today, so near the cap a
 * cheaper fallback can still answer. When none fits, it refuses with "budget used".
 */
export function route(request: RouteRequest): Decision {
	if (request.chain.length === 0) return { ok: false, refusal: refusal('no_model') };
	if (!request.keyConnected) return { ok: false, refusal: refusal('no_key') };

	const usable = request.chain.filter((model) =>
		fits(model, request.inputTokens, request.maxOutputTokens)
	);
	if (usable.length === 0) return { ok: false, refusal: refusal('too_long') };

	for (const [index, model] of usable.entries()) {
		const estimate = worstCaseCost(
			model.pricing,
			request.inputTokens,
			Math.min(request.maxOutputTokens, model.maxOutputTokens)
		);
		if (admit(request.spent, request.cap, estimate) === null) {
			return { ok: true, model, estimate, fallbacks: usable.slice(index + 1) };
		}
	}
	return { ok: false, refusal: refusal('budget_used') };
}
