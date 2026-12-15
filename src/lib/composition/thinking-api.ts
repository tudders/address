// The thinking half of the JSON API (`/api/thinking/**`): who is asking, which agent they mean, how
// a thinking error becomes JSON, and the public shape of settings and usage. Clients build against
// docs/neon/expo-client.md ("Thinking: models, budget, and usage").

import { createAgents } from '$lib/modules/agents/server';
import { roleHasPermission } from '$lib/modules/auth/server';
import type { ModelProfile, UsageRecord } from '$lib/modules/thinking/client';
import {
	capabilitiesOf,
	isFree,
	statusOf,
	tierOf,
	ThinkingError,
	type LedgerScope,
	type OverviewView,
	type SettingsView,
	type Thinking,
	type UsageView
} from '$lib/modules/thinking/server';
import { apiError, ApiRefusal, envOf, respondWith } from './json-api';
import { thinkingFor } from './thinking';

export function respond(work: () => Promise<Response>): Promise<Response> {
	return respondWith(
		'thinking api',
		(cause) =>
			cause instanceof ThinkingError ? apiError(statusOf(cause), cause.code, cause.message) : null,
		work
	);
}

export interface Member {
	readonly env: Env;
	readonly thinking: Thinking;
	readonly organizationId: string;
	readonly userId: string;
}

/** Every thinking endpoint acts for a signed-in member, on their active organisation. */
export function memberOf(platform: App.Platform | undefined, locals: App.Locals): Member {
	const env = envOf(platform);
	if (!locals.user) throw new ApiRefusal(401, 'unauthenticated', 'Sign in to see thinking.');
	const organizationId = locals.session?.activeOrganizationId;
	if (!organizationId) {
		throw new ApiRefusal(403, 'no_organisation', 'Choose an organisation first.');
	}
	return { env, thinking: thinkingFor(env), organizationId, userId: locals.user.id };
}

/**
 * The ledger scope for one of the organisation's agents: one indexed directory read, which is also
 * the ownership check. Another organisation's agent and a missing one are the same 404, and the
 * agent's ledger checks the organisation again on its side.
 */
export async function scopeOf(
	env: Env,
	organizationId: string,
	agentId: string
): Promise<LedgerScope | null> {
	const listing = await createAgents(env).find(organizationId, agentId);
	return listing
		? {
				organizationId,
				agent: { id: listing.agentId, name: listing.name, jurisdiction: listing.jurisdiction }
			}
		: null;
}

export async function agentScope(member: Member, agentId: string): Promise<LedgerScope> {
	const scope = await scopeOf(member.env, member.organizationId, agentId);
	if (!scope) throw new ApiRefusal(404, 'not_found', 'No agent with that id here.');
	return scope;
}

/**
 * Changing models or the budget spends the owner's money, so it takes the same permission as
 * changing the organisation itself.
 */
export async function canChangeThinking(locals: App.Locals): Promise<boolean> {
	const role = await locals.organisationRole();
	return Boolean(role && roleHasPermission(role, { organization: ['update'] }));
}

/**
 * One model on the wire: everything the web picker shows, in the app's terms (models stage 1). A
 * field the provider does not give is absent, never null or guessed. The provider's own entry
 * (`source`) stays inside: its shape is the vendor's, unversioned, and no client may build on it.
 * Each group is picked field by field, so a field added to the domain is not published by accident.
 */
export function modelView(model: ModelProfile) {
	const { tools, search, reasoning, structure, pricing, otherPrices } = model;
	return {
		id: model.id,
		version: model.version,
		name: model.name,
		maker: model.maker,
		description: model.description,
		released: model.released,
		retires: model.retires,
		knowledgeCutoff: model.knowledgeCutoff,
		openWeights: model.openWeights,
		moderated: model.moderated,
		contextWindow: model.contextWindow,
		maxOutputTokens: model.maxOutputTokens,
		perRequestLimits: model.perRequestLimits,
		capabilities: capabilitiesOf(model),
		tier: tierOf(model),
		free: isFree(model),
		modalities: { input: model.modalities.input, output: model.modalities.output },
		tools: {
			supported: tools.supported,
			forced: tools.forced,
			parallel: tools.parallel,
			strict: tools.strict
		},
		search: { supported: search.supported, options: search.options },
		reasoning: {
			supported: reasoning.supported,
			// "Always reasons": asked for none, it does the least it accepts.
			mandatory: reasoning.mandatory,
			efforts: reasoning.efforts,
			defaultEffort: reasoning.defaultEffort,
			returnsText: reasoning.returnsText
		},
		structure: { schema: structure.schema, json: structure.json },
		sampling: model.sampling,
		// Micro-USD per million tokens.
		pricing: {
			input: pricing.input,
			output: pricing.output,
			cachedInput: pricing.cachedInput,
			cacheWrite: pricing.cacheWrite,
			longContext: pricing.longContext && {
				aboveInputTokens: pricing.longContext.aboveInputTokens,
				input: pricing.longContext.input,
				output: pricing.longContext.output,
				cachedInput: pricing.longContext.cachedInput,
				cacheWrite: pricing.longContext.cacheWrite
			}
		},
		// Token prices micro-USD per million tokens; `perRequest` and `perSearch` micro-USD each.
		otherPrices: {
			cacheWrite1h: otherPrices.cacheWrite1h,
			reasoning: otherPrices.reasoning,
			audioIn: otherPrices.audioIn,
			audioOut: otherPrices.audioOut,
			imageIn: otherPrices.imageIn,
			imageOut: otherPrices.imageOut,
			perRequest: otherPrices.perRequest,
			perSearch: otherPrices.perSearch
		},
		evidence: model.evidence.map((figure) => ({
			source: figure.source,
			name: figure.name,
			value: figure.value,
			rank: figure.rank,
			category: figure.category,
			general: figure.general
		}))
	};
}

/**
 * An agent's settings on the wire. The organisation id, the agent id, and sealed keys stay inside.
 * `models` is the key's model list, as its provider published it (empty with no key, or when the
 * list can't be read and nothing is cached); `list` says whose list it is and when it was read.
 */
export function settingsView(view: SettingsView & { rehearsal: boolean }, canChange: boolean) {
	return {
		agent: view.agent,
		settings: {
			version: view.settings.version,
			updatedAt: view.settings.updatedAt,
			dailyBudgetMicroUsd: view.settings.dailyBudgetMicroUsd,
			routes: view.settings.routes,
			// The label and id only: the seal never leaves the agent's ledger.
			key: view.settings.key
				? { connectionId: view.settings.key.connectionId, label: view.settings.key.label }
				: null
		},
		keys: view.keys,
		routes: view.routes.map((route) => ({
			task: route.task,
			label: route.label,
			description: route.description,
			models: route.models,
			default: route.default,
			overridden: route.overridden,
			unlisted: route.unlisted
		})),
		models: (view.list?.models ?? []).map(modelView),
		list: view.list
			? { provider: view.list.provider, listedAt: view.list.listedAt, stale: view.list.stale }
			: null,
		keyConnected: view.keyConnected,
		rehearsal: view.rehearsal,
		canChange
	};
}

function usageRecordView(record: UsageRecord) {
	return {
		id: record.id,
		at: record.at,
		agent: record.agent,
		task: record.task,
		model: record.model,
		tokens: record.tokens,
		costMicroUsd: record.costMicroUsd,
		costSource: record.costSource,
		// Model calls on the one reservation: 1, or a turn's loop steps (recall R2).
		calls: record.calls,
		latencyMs: record.latencyMs,
		causeId: record.causeId,
		outcome: record.outcome,
		refusal: record.refusal
	};
}

/** One agent's usage on the wire. */
export function usageView(view: UsageView) {
	return {
		today: view.report.today,
		days: view.report.days,
		from: view.report.from,
		budget: view.budget,
		totals: view.report.totals,
		byDay: view.report.byDay,
		byModel: view.report.byModel,
		recent: view.recent.map(usageRecordView)
	};
}

/** The organisation's overview on the wire: every reporting agent, in one read. */
export function overviewView(view: OverviewView) {
	return {
		today: view.report.today,
		days: view.report.days,
		from: view.report.from,
		budget: view.budget,
		totals: view.report.totals,
		byDay: view.report.byDay,
		byModel: view.report.byModel,
		agents: view.agents.map((agent) => ({
			agentId: agent.agentId,
			name: agent.name,
			dailyBudgetMicroUsd: agent.dailyBudgetMicroUsd,
			todayMicroUsd: agent.todayMicroUsd,
			windowMicroUsd: agent.windowMicroUsd,
			calls: agent.calls,
			reportedAt: agent.reportedAt
		}))
	};
}
