import {
	agentScope,
	canChangeThinking,
	memberOf,
	respond,
	settingsView
} from '$lib/composition/thinking-api';
import { ApiRefusal, readBody } from '$lib/composition/json-api';
import { routingRules, taskRules, type TaskRoute } from '$lib/modules/thinking/client';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// One agent's model routing and daily budget. Any member can read them; changing them spends the
// owner's money, so it takes an organisation admin. An agent that was never set up reads as the
// recommended defaults at version 0.

export const GET: RequestHandler = ({ locals, params, platform }) =>
	respond(async () => {
		const member = memberOf(platform, locals);
		const scope = await agentScope(member, params.handle);
		const [view, canChange] = await Promise.all([
			member.thinking.viewSettings(scope),
			canChangeThinking(locals)
		]);
		return json(settingsView(view, canChange));
	});

interface SettingsBody {
	dailyBudgetMicroUsd: number;
	routes: TaskRoute[];
}

// Shape only. Which models exist, how many a route may try, and the budget's range are the domain's
// rules, applied by the use case so the refusal is in the product's words.
const settingsBody = createValidator<SettingsBody>({
	type: 'object',
	properties: {
		dailyBudgetMicroUsd: {
			type: 'integer',
			minimum: 0,
			maximum: routingRules.maxDailyBudgetMicroUsd
		},
		routes: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					task: { type: 'string', maxLength: 32, pattern: taskRules.pattern },
					models: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 200 } }
				},
				required: ['task', 'models'],
				additionalProperties: false
			}
		}
	},
	required: ['dailyBudgetMicroUsd', 'routes'],
	additionalProperties: false,
	errorMessage:
		'Send dailyBudgetMicroUsd (a whole number of micro-dollars) and routes ([{ task, models }]).'
});

export const PUT: RequestHandler = ({ request, locals, params, platform }) =>
	respond(async () => {
		const member = memberOf(platform, locals);
		const body = await readBody(request, settingsBody);
		if (!(await canChangeThinking(locals))) {
			throw new ApiRefusal(
				403,
				'forbidden',
				'Only an organisation admin can change models or the budget.'
			);
		}
		const scope = await agentScope(member, params.handle);

		await member.thinking.changeSettings({
			scope,
			actor: `user:${member.userId}`,
			settings: { dailyBudgetMicroUsd: body.dailyBudgetMicroUsd, routes: body.routes }
		});
		const view = await member.thinking.viewSettings(scope);
		return json(settingsView(view, true));
	});
