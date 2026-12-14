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

function modelView(model: ModelProfile) {
	return {
		id: model.id,
		name: model.name,
		maker: model.maker,
		contextWindow: model.contextWindow,
		maxOutputTokens: model.maxOutputTokens,
		capabilities: capabilitiesOf(model),
		tier: tierOf(model),
		free: isFree(model),
		// Micro-USD per million tokens.
		pricing: model.pricing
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
			key: view.settings.key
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
