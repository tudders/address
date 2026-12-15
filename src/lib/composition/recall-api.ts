// What the agent remembers, over JSON and on the Memory page (recall R2, seam 6): the owner's recall
// settings, how far remembering has got, and what remembering the agent's history would cost. Any
// member reads it; only an admin (`agent: manage`) changes it. The home keeps the settings and the
// progress (seam 4); the cost is priced here, from thinking's settings view, because it joins two
// modules. Clients build against docs/neon/expo-client.md ("Memory: what the agent remembers").

import {
	recallRules,
	type OpenedHome,
	type RecallChange,
	type RecallStatus
} from '$lib/modules/agents/server';
import type { ModelProfile } from '$lib/modules/thinking/client';
import { ThinkingError } from '$lib/modules/thinking/server';
import { createValidator, type Validator } from '$lib/shared/validation';
import { thinkingFor } from './thinking';
import { scopeOf } from './thinking-api';

/** `GET`/`PUT /api/agents/<id>/recall`: the home's status, plus what the history left would cost. */
export type RecallView = RecallStatus & {
	/**
	 * Micro-USD: the history items still to remember, priced at the agent's `extract` model. 0 when
	 * none are left; null with no key, or when the price cannot be read.
	 */
	readonly historyEstimateMicroUsd: number | null;
};

/** Tokens one history item costs to extract, as B measured them (`recallRules`, seam 6). */
export interface TokensPerItem {
	readonly input: number;
	readonly output: number;
}

/**
 * The measured cost of one history item, or null while it is unmeasured (all zero): an estimate is
 * never guessed, and "about $0.00" would be one.
 */
export function measuredTokensPerItem(measured: TokensPerItem): TokensPerItem | null {
	return measured.input > 0 || measured.output > 0 ? measured : null;
}

/** `remaining` items at the model's list prices (micro-USD per million tokens), rounded up. */
export function historyEstimate(
	remaining: number,
	pricing: Pick<ModelProfile['pricing'], 'input' | 'output'>,
	perItem: TokensPerItem
): number {
	const perMillion = perItem.input * pricing.input + perItem.output * pricing.output;
	return Math.ceil((remaining * perMillion) / 1_000_000);
}

/**
 * What the history left would cost on the agent's `extract` model: the first in its route, priced
 * from its key's list. Reads thinking only while there is history left to remember.
 */
async function estimateFor(
	env: Env,
	organizationId: string,
	agentId: string,
	remaining: number
): Promise<number | null> {
	if (remaining === 0) return 0;
	const perItem = measuredTokensPerItem(recallRules.historyTokensPerItem);
	if (!perItem) return null;
	const scope = await scopeOf(env, organizationId, agentId);
	if (!scope) return null;
	try {
		const view = await thinkingFor(env).viewSettings(scope);
		const modelId = view.routes.find((route) => route.task === 'extract')?.models[0];
		const model = view.list?.models.find((listed) => listed.id === modelId);
		return model ? historyEstimate(remaining, model.pricing, perItem) : null;
	} catch (cause) {
		// The ledger being down costs the owner the estimate, not the page.
		if (cause instanceof ThinkingError) return null;
		throw cause;
	}
}

/** The view on the wire, field by field, so a field added to the domain is not published by accident. */
export function recallView(
	status: RecallStatus,
	historyEstimateMicroUsd: number | null
): RecallView {
	const { settings, remembered, history } = status;
	return {
		settings: {
			on: settings.on,
			history: settings.history,
			content: { email: settings.content.email, webhook: settings.content.webhook }
		},
		updatedAt: status.updatedAt,
		updatedBy: status.updatedBy,
		remembered: { through: remembered.through, waiting: remembered.waiting },
		history: {
			items: history.items,
			remaining: history.remaining,
			pausedUntil: history.pausedUntil
		},
		historyEstimateMicroUsd
	};
}

/** Reads the home's recall status and prices it. Throws the home's errors (`AgentNotFoundError`). */
export async function readRecall(
	env: Env,
	organizationId: string,
	home: OpenedHome
): Promise<RecallView> {
	return viewOf(env, organizationId, home, await home.recall());
}

/** Changes the settings as `user:<userId>` and answers the new view. The caller checked `manage`. */
export async function changeRecall(
	env: Env,
	organizationId: string,
	home: OpenedHome,
	change: RecallChange,
	userId: string
): Promise<RecallView> {
	return viewOf(env, organizationId, home, await home.changeRecall(change, `user:${userId}`));
}

async function viewOf(
	env: Env,
	organizationId: string,
	home: OpenedHome,
	status: RecallStatus
): Promise<RecallView> {
	const estimate = await estimateFor(env, organizationId, home.agentId, status.history.remaining);
	return recallView(status, estimate);
}

const changeMessage =
	'Send at least one of on, history, and content ({ email, webhook }), each true or false, and nothing else.';

// Booleans only, nothing unknown, and at least one switch: a change that changes nothing is a
// mistake worth telling the client about.
const changeShape = createValidator<RecallChange>({
	type: 'object',
	properties: {
		on: { type: 'boolean' },
		history: { type: 'boolean' },
		content: {
			type: 'object',
			properties: { email: { type: 'boolean' }, webhook: { type: 'boolean' } },
			additionalProperties: false,
			minProperties: 1
		}
	},
	additionalProperties: false,
	minProperties: 1,
	errorMessage: changeMessage
});

/** Cabidela takes an array for `type: 'object'` (`[true]` passed), so arrays are refused first. */
export const recallChangeBody: Validator<RecallChange> = {
	parse: (payload) =>
		Array.isArray(payload) ? { ok: false, message: changeMessage } : changeShape.parse(payload)
};

/** The Memory page's switches: one form per switch, naming it and the value it turns it to. */
export const recallSwitches = ['on', 'history', 'email', 'webhook'] as const;
export type RecallSwitch = (typeof recallSwitches)[number];

/** One switch of the Memory page, as the change the home takes. */
export function recallChangeOf(setting: RecallSwitch, on: boolean): RecallChange {
	return setting === 'on' || setting === 'history'
		? { [setting]: on }
		: { content: { [setting]: on } };
}
