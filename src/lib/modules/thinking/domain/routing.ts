import { admit, budgetRules, defaultDailyBudget } from './budget';
import {
	capabilitiesOf,
	fits,
	hasCapabilities,
	isSelectable,
	searchHold,
	tierOf,
	worstCaseCost,
	type ModelCapability,
	type ModelId,
	type ModelProfile
} from './model';
import type { MicroUsd } from './money';
import { refusal, type Refusal } from './refusal';
import { fallbackTask, isKnownTask, isTaskKind, profileOf, type TaskKind } from './task';

// Routing: which models think for which task, in order. The first model is the choice; the rest are
// fallbacks, tried in order when one is down or rate-limited, or when the day's remaining budget
// cannot cover it. The default route is a rule over the provider's list (models stage 1); each
// agent's owner overrides it per task. No model is named in code.

/** An ordered list of models for one task. The first is the choice; the rest are fallbacks. */
export interface TaskRoute {
	readonly task: TaskKind;
	readonly models: readonly ModelId[];
}

/**
 * One agent's thinking settings. Only overrides of the default are stored, so a new agent, or one
 * whose owner never chose, follows the default as the provider's list changes.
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

/** Where every agent starts: the default routes and a dollar a day. */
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
	maxDailyBudgetMicroUsd: budgetRules.maxDailyMicroUsd,
	/** How many models a default route proposes. */
	defaultRouteLength: 3,
	/** A model the provider will retire within this many days is never proposed. */
	retiringWithinDays: 30
} as const;

const dayMs = 86_400_000;

/** The provider's overall quality figure for the model, if it publishes one. */
function generalFigure(model: ModelProfile): number | undefined {
	return model.evidence.find((figure) => figure.general)?.value;
}

function retiresSoon(model: ModelProfile, now: Date): boolean {
	if (!model.retires) return false;
	const at = Date.parse(model.retires);
	return Number.isFinite(at) && at - now.getTime() <= routingRules.retiringWithinDays * dayMs;
}

/** An alias (a `-latest` id, say) whose version is another model in the same list. */
function isAliasIn(models: readonly ModelProfile[], model: ModelProfile): boolean {
	const version = model.version;
	return (
		version !== undefined &&
		version !== model.id &&
		models.some((other) => other !== model && other.id === version)
	);
}

/**
 * Cheapest input first, then cheapest output; a tie on price goes to the highest general figure
 * (models without one after); then by id. Cheapest first for every task, for now (Sam, 2026-12-15:
 * quality first put everyday work on a model ten times Haiku's price).
 */
function byPriceThenEvidence(a: ModelProfile, b: ModelProfile): number {
	if (a.pricing.input !== b.pricing.input) return a.pricing.input - b.pricing.input;
	if (a.pricing.output !== b.pricing.output) return a.pricing.output - b.pricing.output;
	const figureA = generalFigure(a);
	const figureB = generalFigure(b);
	if (figureA !== figureB) {
		if (figureA === undefined) return 1;
		if (figureB === undefined) return -1;
		return figureB - figureA;
	}
	return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The route the app proposes for a task from a provider's list: models an owner could pick that have
 * what the task needs, not retiring within 30 days, and not an alias of another listed model; from
 * the task's tiers (economy for everyday work, standard or flagship for hard reasoning) when the list
 * has any there, else from any tier; cheapest first (input, then output price), a tie going to the
 * provider's general quality figure; up to three, with a second maker among the fallbacks when the list has one. Free models
 * are proposed like any other (Sam, 2026-12-14). A kind nobody routes is routed like a reply.
 */
export function defaultRoute(
	models: readonly ModelProfile[],
	task: TaskKind,
	now: Date
): readonly ModelId[] {
	const profile = profileOf(task);
	const eligible = models.filter(
		(model) =>
			isSelectable(model) &&
			hasCapabilities(model, profile.needs) &&
			!retiresSoon(model, now) &&
			!isAliasIn(models, model)
	);
	const inTier = eligible.filter((model) => profile.tiers.includes(tierOf(model)));
	const ranked = [...(inTier.length > 0 ? inTier : eligible)].sort(byPriceThenEvidence);

	const length = routingRules.defaultRouteLength;
	let chosen = ranked.slice(0, length);
	const maker = chosen[0]?.maker;
	if (chosen.length > 1 && chosen.every((model) => model.maker === maker)) {
		const other = ranked.find((model) => model.maker !== maker);
		if (other) chosen = [...chosen.slice(0, Math.min(chosen.length, length - 1)), other];
	}
	return chosen.map((model) => model.id);
}

function routeIn(routes: readonly TaskRoute[], task: TaskKind): readonly ModelId[] | undefined {
	const found = routes.find((route) => route.task === task);
	return found && found.models.length > 0 ? found.models : undefined;
}

/**
 * The route the agent's owner chose for a task, if any. A kind with no route of its own and no
 * profile of its own borrows the owner's chat reply route.
 */
export function ownRoute(
	settings: ThinkingSettings,
	task: TaskKind
): readonly ModelId[] | undefined {
	return (
		routeIn(settings.routes, task) ??
		(isKnownTask(task) ? undefined : routeIn(settings.routes, fallbackTask))
	);
}

/**
 * The models a task tries, in order: the owner's route with the models the provider no longer lists
 * skipped, else (nothing chosen, or nothing chosen still listed) the default route.
 */
export function chainFor(
	settings: ThinkingSettings,
	task: TaskKind,
	models: readonly ModelProfile[],
	now: Date
): readonly ModelProfile[] {
	const byId = new Map(models.map((model) => [model.id, model]));
	const pick = (ids: readonly ModelId[]) =>
		ids.flatMap((id) => {
			const model = byId.get(id);
			return model ? [model] : [];
		});
	const own = pick(ownRoute(settings, task) ?? []);
	return own.length > 0 ? own : pick(defaultRoute(models, task, now));
}

/** What an owner is told when a model lacks something a task needs. */
const needPhrases: Readonly<Record<ModelCapability, (task: string) => string>> = {
	tools: (task) => `This model can't use the tools ${task} needs.`,
	search: (task) => `This model can't search the web as ${task} needs.`,
	vision: (task) => `This model can't see the images ${task} needs.`,
	reasoning: (task) => `This model can't reason as ${task} needs.`,
	'structured-output': (task) => `This model can't answer in the structure ${task} needs.`
};

export type SettingsCheck = { ok: true; value: ThinkingSettings } | { ok: false; problem: string };

function isBudget(value: unknown): value is MicroUsd {
	return (
		typeof value === 'number' &&
		Number.isInteger(value) &&
		value >= 0 &&
		value <= routingRules.maxDailyBudgetMicroUsd
	);
}

const sameModels = (a: readonly ModelId[], b: readonly ModelId[] | undefined) =>
	b !== undefined && a.length === b.length && a.every((id, index) => id === b[index]);

function checkModels(route: TaskRoute, byId: ReadonlyMap<ModelId, ModelProfile>): string | null {
	const needs = profileOf(route.task).needs;
	for (const id of route.models) {
		const model = byId.get(id);
		if (!model) return `"${id}" is not offered by this provider.`;
		if (!isSelectable(model)) {
			return `"${id}" can't use tools and search the web, which every model here must.`;
		}
		const has = capabilitiesOf(model);
		const missing = needs.find((need) => !has.includes(need));
		if (missing) return needPhrases[missing](route.task);
	}
	return null;
}

function checkRoutes(
	routes: readonly TaskRoute[],
	models: readonly ModelProfile[],
	kept: readonly TaskRoute[]
): string | null {
	if (routes.length > routingRules.maxRoutes) {
		return `An agent can route at most ${routingRules.maxRoutes} tasks.`;
	}
	const byId = new Map(models.map((model) => [model.id, model]));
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
		// A route the owner left as it was is kept even if the provider has since dropped a model in
		// it: routing skips that model, and the owner sees it marked. Only a change is checked.
		const unchanged = sameModels(route.models, routeIn(kept, route.task));
		if (!unchanged) {
			const problem = checkModels(route, byId);
			if (problem) return problem;
		}
	}
	return null;
}

/**
 * Decides whether settings an owner sent can be stored. Every model in a changed route must be one
 * the provider lists, that an owner can pick, and that has what the task needs. `kept` is the
 * agent's routes as stored: a route sent back unchanged is not checked again.
 */
export function checkSettings(
	settings: ThinkingSettings,
	models: readonly ModelProfile[],
	kept: readonly TaskRoute[] = []
): SettingsCheck {
	if (!isBudget(settings.dailyBudgetMicroUsd)) {
		return { ok: false, problem: 'The daily budget must be between $0 and $1,000.' };
	}
	const problem = checkRoutes(settings.routes, models, kept);
	if (problem) return { ok: false, problem };

	return {
		ok: true,
		value: {
			routes: settings.routes.map((route) => ({ task: route.task, models: [...route.models] })),
			dailyBudgetMicroUsd: settings.dailyBudgetMicroUsd
		}
	};
}

/** Whether two routes name the same models in the same order. */
export function sameRoute(a: readonly ModelId[], b: readonly ModelId[] | undefined): boolean {
	return sameModels(a, b);
}

export interface RouteRequest {
	/** The task's models in order, already looked up in the provider's list. */
	readonly chain: readonly ModelProfile[];
	readonly keyConnected: boolean;
	/** What the agent has spent today plus what its live reservations hold. */
	readonly spent: MicroUsd;
	/** The agent's daily cap. */
	readonly cap: MicroUsd;
	readonly inputTokens: number;
	readonly maxOutputTokens: number;
	/** The call may search the web: each model's hold adds `searchHold` (recall R2, decision 4). */
	readonly webSearch?: boolean;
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
 * The routing decision, as a pure function. With no key nothing else matters. Otherwise it picks the
 * first model in the chain that can hold the prompt and whose worst-case cost (the answer at the
 * smaller of the task's cap and the model's largest answer) fits what is left of the agent's budget
 * today, so near the cap a cheaper fallback can still answer. When none fits, it refuses with
 * "budget used".
 */
export function route(request: RouteRequest): Decision {
	// An agent with no key has no list to route from, so "no key" comes before "no model".
	if (!request.keyConnected) return { ok: false, refusal: refusal('no_key') };
	if (request.chain.length === 0) return { ok: false, refusal: refusal('no_model') };

	const usable = request.chain.filter((model) =>
		fits(model, request.inputTokens, request.maxOutputTokens)
	);
	if (usable.length === 0) return { ok: false, refusal: refusal('too_long') };

	for (const [index, model] of usable.entries()) {
		const estimate =
			worstCaseCost(
				model.pricing,
				request.inputTokens,
				Math.min(request.maxOutputTokens, model.maxOutputTokens)
			) + (request.webSearch ? searchHold(model) : 0);
		if (admit(request.spent, request.cap, estimate) === null) {
			return { ok: true, model, estimate, fallbacks: usable.slice(index + 1) };
		}
	}
	return { ok: false, refusal: refusal('budget_used') };
}

export interface ExtensionRequest {
	/** The model the reservation holds for. */
	readonly model: ModelProfile;
	/** What the agent has spent today plus every other live hold: not this reservation's own. */
	readonly spent: MicroUsd;
	/** What the calls on this reservation have cost so far. */
	readonly spentSoFar: MicroUsd;
	/** The cap this thought may reach (its share, `capFor`). */
	readonly cap: MicroUsd;
	readonly inputTokens: number;
	readonly maxOutputTokens: number;
	/** The next call may search: it adds `searchHold`, as `route` does. */
	readonly webSearch?: boolean;
}

/**
 * Whether one more call fits on an open reservation (recall R2, decision 2): the hold becomes what
 * the calls so far cost plus the next one's worst case, if that and everything else today fit under
 * the cap. The model is not re-chosen: a thought keeps its model until it fails.
 */
export function extension(
	request: ExtensionRequest
):
	| { readonly ok: true; readonly estimate: MicroUsd }
	| { readonly ok: false; readonly refusal: Refusal } {
	const { model } = request;
	if (!fits(model, request.inputTokens, request.maxOutputTokens)) {
		return { ok: false, refusal: refusal('too_long') };
	}
	const estimate =
		request.spentSoFar +
		worstCaseCost(
			model.pricing,
			request.inputTokens,
			Math.min(request.maxOutputTokens, model.maxOutputTokens)
		) +
		(request.webSearch ? searchHold(model) : 0);
	return admit(request.spent, request.cap, estimate) === null
		? { ok: true, estimate }
		: { ok: false, refusal: refusal('budget_used') };
}
