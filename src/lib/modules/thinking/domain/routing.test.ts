import { describe, expect, it } from 'vitest';

import { admit, dayOf, daysEnding } from './budget';
import type { ModelProfile } from './model';
import {
	chainFor,
	checkSettings,
	defaultSettings,
	route,
	type RouteRequest,
	type ThinkingSettings
} from './routing';
import { isTaskKind, profileOf } from './task';

function model(id: string, input: number, output: number, contextWindow = 200_000): ModelProfile {
	return {
		id,
		name: id,
		host: 'test',
		maker: 'test',
		contextWindow,
		maxOutputTokens: 8_192,
		capabilities: [],
		pricing: { input, output, cachedInput: input / 10, cacheWrite: input }
	};
}

// $1 in / $5 out per Mtok, and a model a tenth of the price.
const fast = model('maker/fast', 1_000_000, 5_000_000);
const cheap = model('maker/cheap', 100_000, 500_000);
const big = model('maker/big', 5_000_000, 25_000_000);

const policy = {
	reply: [fast.id, cheap.id],
	plan: [big.id, fast.id],
	classify: [cheap.id]
};

// One agent's settings: its own plan route, and a cap of its own.
const settings: ThinkingSettings = {
	routes: [{ task: 'plan', models: [fast.id] }],
	dailyBudgetMicroUsd: 50_000
};

describe("choosing an agent's models for a task", () => {
	it('starts a new agent on the recommended routes and a dollar a day', () => {
		expect(defaultSettings).toMatchObject({
			routes: [],
			dailyBudgetMicroUsd: 1_000_000,
			version: 0
		});
		expect(chainFor(policy, defaultSettings, 'reply')).toEqual([fast.id, cheap.id]);
	});

	it("uses the agent's own route over the recommendation, and the recommendation elsewhere", () => {
		expect(chainFor(policy, settings, 'plan')).toEqual([fast.id]);
		expect(chainFor(policy, settings, 'reply')).toEqual([fast.id, cheap.id]);
	});

	it('routes a kind nobody has routed like a chat reply, at both levels', () => {
		expect(isTaskKind('triage-inbox')).toBe(true);
		expect(chainFor(policy, defaultSettings, 'triage-inbox')).toEqual([fast.id, cheap.id]);
		const replies = { ...settings, routes: [{ task: 'reply', models: [cheap.id] }] };
		expect(chainFor(policy, replies, 'triage-inbox')).toEqual([cheap.id]);
		expect(profileOf('triage-inbox')).toEqual(profileOf('reply'));
	});
});

describe('the route decision', () => {
	const base: RouteRequest = {
		chain: [fast, cheap],
		keyConnected: true,
		spent: 0,
		cap: 1_000_000,
		inputTokens: 2_000,
		maxOutputTokens: 1_000
	};

	it('picks the first model and reserves its worst case, keeping the rest as fallbacks', () => {
		const decision = route(base);
		expect(decision).toEqual({
			ok: true,
			model: fast,
			estimate: 2_000 + 5_000,
			fallbacks: [cheap]
		});
	});

	it('refuses with "no key connected" before looking at money', () => {
		expect(route({ ...base, keyConnected: false })).toMatchObject({
			ok: false,
			refusal: { code: 'no_key' }
		});
	});

	it('refuses when no model is set', () => {
		expect(route({ ...base, chain: [] })).toMatchObject({
			ok: false,
			refusal: { code: 'no_model' }
		});
	});

	it("refuses with the agent's budget used when nothing fits what is left", () => {
		const decision = route({ ...base, spent: 999_990 });
		expect(decision).toMatchObject({
			ok: false,
			refusal: { code: 'budget_used', message: "This agent's daily model budget is used." }
		});
	});

	it('falls back to a cheaper model near the cap rather than refusing', () => {
		// 7,000 µ$ for `fast` does not fit in 5,000; 700 µ$ for `cheap` does.
		const decision = route({ ...base, spent: 995_000 });
		expect(decision).toMatchObject({ ok: true, model: cheap, estimate: 700, fallbacks: [] });
	});

	it("pauses the agent's thinking at a cap of zero", () => {
		expect(route({ ...base, cap: 0 })).toMatchObject({
			ok: false,
			refusal: { code: 'budget_used' }
		});
	});

	it('skips models whose context window cannot hold the prompt', () => {
		const small = model('maker/small', 1, 1, 1_500);
		expect(route({ ...base, chain: [small, cheap] })).toMatchObject({ ok: true, model: cheap });
		expect(route({ ...base, chain: [small] })).toMatchObject({
			ok: false,
			refusal: { code: 'too_long' }
		});
	});
});

describe('budgets', () => {
	it('admits a call that lands exactly on the cap and refuses one a micro-dollar over', () => {
		expect(admit(40, 100, 60)).toBeNull();
		expect(admit(40, 100, 61)).toBe('budget_used');
	});

	it('pauses all thinking on a cap of zero, even a call to a free model', () => {
		expect(admit(0, 0, 0)).toBe('budget_used');
		expect(admit(0, 1, 0)).toBeNull();
	});

	it('counts days in UTC', () => {
		expect(dayOf(new Date('2026-12-09T23:59:59.999Z'))).toBe('2026-12-09');
		expect(dayOf(new Date('2026-12-10T00:00:00.000Z'))).toBe('2026-12-10');
		expect(daysEnding('2026-03-01', 3)).toEqual(['2026-02-27', '2026-02-28', '2026-03-01']);
	});
});

describe('checking settings an owner sent', () => {
	const knows = (id: string) => [fast.id, cheap.id, big.id].includes(id);

	it('accepts known models and a budget in range', () => {
		expect(checkSettings(settings, knows)).toEqual({ ok: true, value: settings });
	});

	it.each([
		[{ ...settings, dailyBudgetMicroUsd: -1 }, 'between $0 and $1,000'],
		[{ ...settings, dailyBudgetMicroUsd: 1.5 }, 'between $0 and $1,000'],
		[
			{ ...settings, routes: [{ task: 'plan', models: ['who/knows'] }] },
			'not a model this app can price'
		],
		[{ ...settings, routes: [{ task: 'plan', models: [] }] }, 'at least one model'],
		[{ ...settings, routes: [{ task: 'plan', models: [fast.id, fast.id] }] }, 'twice'],
		[
			{
				...settings,
				routes: [
					{ task: 'plan', models: [fast.id] },
					{ task: 'plan', models: [cheap.id] }
				]
			},
			'route "plan" twice'
		],
		[{ ...settings, routes: [{ task: 'Not A Task', models: [fast.id] }] }, 'not a task kind'],
		[
			{ ...settings, routes: [{ task: 'plan', models: [fast.id, cheap.id, big.id, 'a', 'b'] }] },
			'at most 4'
		]
	])('refuses %# with a reason', (candidate, reason) => {
		const checked = checkSettings(candidate as ThinkingSettings, knows);
		expect(checked.ok).toBe(false);
		if (!checked.ok) expect(checked.problem).toContain(reason);
	});
});
