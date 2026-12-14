// One agent's thinking: which models think for each task, chosen from its key's model list, its
// daily budget, and what its thinking cost. A protocol adapter: it reads a form, validates it, names
// a use case, and turns the result into a message. Changing models or the budget, and refreshing the
// list, are gated server-side on the admin permission.

import { canChangeThinking, scopeOf } from '$lib/composition/thinking-api';
import { thinkingFor } from '$lib/composition/thinking';
import {
	formatUsd,
	routingRules,
	taskKinds,
	usdToMicro,
	type TaskKind,
	type TaskRoute
} from '$lib/modules/thinking/client';
import {
	InvalidSettingsError,
	ThinkingError,
	type LedgerScope
} from '$lib/modules/thinking/server';
import { createValidator, formDataToObject } from '$lib/shared/validation';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

/** The agent, if it is the active organisation's. Another organisation's is not found. */
async function agentOf(
	locals: App.Locals,
	platform: App.Platform,
	agentId: string
): Promise<LedgerScope | null> {
	const organizationId = locals.session?.activeOrganizationId;
	if (!organizationId) return null;
	return scopeOf(platform.env, organizationId, agentId);
}

export const load: PageServerLoad = async ({ locals, params, platform }) => {
	if (!locals.user) redirect(303, '/login');
	if (!platform) error(503, 'Platform bindings are unavailable.');
	const scope = await agentOf(locals, platform, params.agent);
	if (!scope) error(404, 'Agent not found.');
	const thinking = thinkingFor(platform.env);

	// Both sections stream behind their own skeletons (ADR 0003); the agent check is one indexed
	// read and the permission is the session's cached role.
	return {
		agentId: scope.agent.id,
		name: scope.agent.name,
		canChange: await canChangeThinking(locals),
		settings: thinking.viewSettings(scope),
		usage: thinking.viewUsage(scope, 7)
	};
};

// One route per known task (`route-<task>`): model ids in order, comma-separated, or empty for the
// default. A task left out of the form keeps what it has. Plus the budget in dollars as typed.
const settingsForm = createValidator<Record<string, string>>({
	type: 'object',
	properties: {
		dailyBudgetUsd: { type: 'string', pattern: '^[0-9]{1,4}(\\.[0-9]{1,6})?$' },
		...Object.fromEntries(
			taskKinds.map((task) => [
				`route-${task}`,
				{ type: 'string', maxLength: (routingRules.maxModelsPerRoute + 1) * 201 }
			])
		)
	},
	required: ['dailyBudgetUsd'],
	additionalProperties: false,
	errorMessage: 'Choose models for each task and a daily budget in dollars, like 2 or 0.50.'
});

/** The routes a save asks for: each task in the form as posted, every other as it was. */
function routesFrom(
	form: Record<string, string>,
	stored: readonly TaskRoute[]
): readonly TaskRoute[] {
	const posted = new Map<TaskKind, string[]>(
		taskKinds.flatMap((task) => {
			const raw = form[`route-${task}`];
			if (raw === undefined) return [];
			const models = raw
				.split(',')
				.map((id) => id.trim())
				.filter(Boolean);
			return [[task, models] as [TaskKind, string[]]];
		})
	);
	return [
		...stored.filter((route) => !posted.has(route.task)),
		// An empty route is the default: nothing is stored, so the task follows the list.
		...[...posted]
			.filter(([, models]) => models.length > 0)
			.map(([task, models]) => ({ task, models }))
	];
}

const keyForm = createValidator<{ connectionId?: string }>({
	type: 'object',
	properties: { connectionId: { type: 'string', maxLength: 200 } },
	additionalProperties: false,
	errorMessage: 'Choose a key, or no key.'
});

export const actions: Actions = {
	/** Which of the organisation's keys this agent thinks on. Sealed once, here (agents stage 5). */
	async chooseKey({ request, locals, params, platform }) {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform) return fail(503, { problem: 'Platform bindings are unavailable.' });

		const parsed = keyForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { problem: parsed.message });
		if (!(await canChangeThinking(locals))) {
			return fail(403, { problem: "Only an organisation admin can choose an agent's key." });
		}
		const scope = await agentOf(locals, platform, params.agent);
		if (!scope) return fail(404, { problem: 'Agent not found.' });

		const thinking = thinkingFor(platform.env);
		try {
			const current = await thinking.viewSettings(scope);
			const saved = await thinking.changeSettings({
				scope,
				actor: `user:${user.id}`,
				settings: current.settings,
				connectionId: parsed.value.connectionId || null
			});
			return {
				message: saved.key
					? `${scope.agent.name} now thinks on ${saved.key.label}.`
					: `${scope.agent.name} has no key now.`
			};
		} catch (cause) {
			if (cause instanceof InvalidSettingsError) return fail(400, { problem: cause.message });
			if (cause instanceof ThinkingError) return fail(503, { problem: cause.message });
			throw cause;
		}
	},

	async save({ request, locals, params, platform }) {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform) return fail(503, { problem: 'Platform bindings are unavailable.' });

		const parsed = settingsForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { problem: parsed.message });
		if (!(await canChangeThinking(locals))) {
			return fail(403, { problem: 'Only an organisation admin can change models or the budget.' });
		}
		const scope = await agentOf(locals, platform, params.agent);
		if (!scope) return fail(404, { problem: 'Agent not found.' });

		const thinking = thinkingFor(platform.env);
		try {
			const current = await thinking.viewSettings(scope);
			// Checked against the key's list and each task's needs by the use case: a model the list
			// does not offer, or one that lacks what the task needs, is refused and nothing is saved.
			const routes = routesFrom(parsed.value, current.settings.routes);
			const saved = await thinking.changeSettings({
				scope,
				actor: `user:${user.id}`,
				settings: {
					dailyBudgetMicroUsd: usdToMicro(Number(parsed.value.dailyBudgetUsd)),
					routes
				}
			});
			return {
				message: `Saved. ${scope.agent.name} now stops thinking at ${formatUsd(saved.dailyBudgetMicroUsd)} a day.`
			};
		} catch (cause) {
			if (cause instanceof InvalidSettingsError) return fail(400, { problem: cause.message });
			if (cause instanceof ThinkingError) return fail(503, { problem: cause.message });
			throw cause;
		}
	},

	/**
	 * Reads the key's model list from its provider now, rather than when the cached copy goes stale:
	 * after the provider adds a model, or to see whether a failing list reads again. Every agent on the
	 * same key sees the new list.
	 */
	async refreshModels({ locals, params, platform }) {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform) return fail(503, { problem: 'Platform bindings are unavailable.' });
		if (!(await canChangeThinking(locals))) {
			return fail(403, { problem: 'Only an organisation admin can refresh the model list.' });
		}
		const scope = await agentOf(locals, platform, params.agent);
		if (!scope) return fail(404, { problem: 'Agent not found.' });

		try {
			const list = await thinkingFor(platform.env).refreshModels(scope);
			if (!list || list.stale) {
				return fail(503, { problem: "The model provider's list could not be read just now." });
			}
			return { message: `Model list refreshed: ${list.models.length} models.` };
		} catch (cause) {
			if (cause instanceof ThinkingError) return fail(503, { problem: cause.message });
			throw cause;
		}
	},

	/**
	 * One short classify thought on the organisation's key, for this agent, so an owner can see the
	 * whole path work: the screen, the route, the budget check, the call, and the cost in the usage
	 * below. Outside production with no key, it is a rehearsal and calls no model.
	 */
	async tryThought({ locals, params, platform }) {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform) return fail(503, { problem: 'Platform bindings are unavailable.' });
		if (!(await canChangeThinking(locals))) {
			return fail(403, { problem: 'Only an organisation admin can send a test thought.' });
		}
		const scope = await agentOf(locals, platform, params.agent);
		if (!scope) return fail(404, { problem: 'Agent not found.' });

		const thought = await thinkingFor(platform.env).think({
			organizationId: scope.organizationId,
			agent: scope.agent,
			task: 'classify',
			messages: [
				{ trust: 'instruction', role: 'system', content: 'Answer in one short sentence.' },
				{
					trust: 'instruction',
					role: 'user',
					content: 'Is this a test of the thinking settings? Answer yes or no.'
				}
			],
			causeId: `settings:${user.id}`
		});
		// A refusal is an answer, not a failure: it is recorded in the usage below, and returning it as
		// a success lets the page refresh that section to show it.
		if (!thought.ok) return { problem: thought.refusal.message };
		return {
			thought: {
				text: thought.text,
				model: thought.model,
				cost: formatUsd(thought.usage?.costMicroUsd ?? 0)
			}
		};
	}
};
