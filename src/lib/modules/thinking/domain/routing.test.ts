import { describe, expect, it } from 'vitest';

import { admit, dayOf, daysEnding } from './budget';
import type { ModelCapability, ModelProfile } from './model';
import { aModel, general, priced } from './model.testing';
import {
	chainFor,
	checkSettings,
	defaultRoute,
	defaultSettings,
	ownRoute,
	route,
	type RouteRequest,
	type ThinkingSettings
} from './routing';
import { isTaskKind, profileOf, tasks, type KnownTask, type TaskProfile } from './task';

function model(id: string, input: number, output: number, contextWindow = 200_000): ModelProfile {
	return aModel(id, { contextWindow, pricing: priced(input, output) });
}

// $1 in / $5 out per Mtok, and a model a tenth of the price.
const fast = model('maker/fast', 1_000_000, 5_000_000);
const cheap = model('maker/cheap', 100_000, 500_000);
const big = model('maker/big', 5_000_000, 25_000_000);

const now = new Date('2026-12-14T12:00:00Z');

// A provider's list, shaped like the real one on 2026-12-14 (general index, USD per Mtok in):
// Haiku 5.5 (37, $0.10), Muse Ember (36, $0.10), Gemini 3.8 Flash (31, $0.825), Sonnet 5.5 (55, $2),
// Opus 5.5 (59, $4), GPT-6.2 Sol (57, $2).
const haiku = aModel('anthropic/claude-haiku-5.5', {
	pricing: priced(100_000, 500_000),
	evidence: general(37)
});
const muse = aModel('meta/muse-ember', {
	pricing: priced(100_000, 500_000),
	evidence: general(36)
});
const flash = aModel('google/gemini-3.8-flash', {
	pricing: priced(825_000, 4_125_000),
	evidence: general(31)
});
const sonnet = aModel('anthropic/claude-sonnet-5.5', {
	pricing: priced(2_000_000, 10_000_000),
	evidence: general(55)
});
const opus = aModel('anthropic/claude-opus-5.5', {
	pricing: priced(4_000_000, 20_000_000),
	evidence: general(59)
});
const sol = aModel('openai/gpt-6.2-sol', {
	pricing: priced(2_000_000, 10_000_000),
	evidence: general(57)
});
const listed = [sonnet, flash, haiku, opus, muse, sol];

describe('the default route a list proposes for a task', () => {
	it('takes economy models for everyday tasks, cheapest first, with another maker in it', () => {
		expect(defaultRoute(listed, 'reply', now)).toEqual([haiku.id, muse.id, flash.id]);
	});

	it('takes standard or flagship models for hard reasoning, cheapest first', () => {
		expect(defaultRoute(listed, 'reason', now)).toEqual([sol.id, sonnet.id, opus.id]);
	});

	it('routes a kind nobody routes like a chat reply', () => {
		expect(defaultRoute(listed, 'triage-inbox', now)).toEqual(defaultRoute(listed, 'reply', now));
	});

	it('puts the cheapest first, however highly a dearer model scores (Sam, 2026-12-15)', () => {
		const unrated = aModel('lab/unrated', { pricing: priced(50_000, 100_000) });
		const dearer = aModel('lab/dearer', { pricing: priced(900_000, 1), evidence: general(90) });
		expect(defaultRoute([dearer, haiku, unrated], 'reply', now)).toEqual([
			unrated.id,
			haiku.id,
			dearer.id
		]);
	});

	it('breaks a tie on input price by output price', () => {
		const wordy = aModel('lab/wordy', { pricing: priced(100_000, 900_000), evidence: general(90) });
		expect(defaultRoute([wordy, haiku], 'reply', now)).toEqual([haiku.id, wordy.id]);
	});

	it('breaks a tie on price by the general figure, models without one after', () => {
		const unrated = aModel('lab/unrated', { pricing: haiku.pricing });
		expect(defaultRoute([unrated, muse, haiku], 'reply', now)).toEqual([
			haiku.id,
			muse.id,
			unrated.id
		]);
	});

	it('never proposes a model without what the task needs', () => {
		const shapeless = aModel('lab/shapeless', {
			pricing: priced(10_000, 10_000),
			evidence: general(90),
			structure: { schema: false, json: true }
		});
		// No task needs a capability today (recall R2 took `plan`'s away), so one stands in.
		needing('plan', ['structured-output'], () => {
			expect(defaultRoute([shapeless, haiku], 'plan', now)).toEqual([haiku.id]);
		});
		expect(defaultRoute([shapeless, haiku], 'reply', now)[0]).toBe(shapeless.id);
	});

	it('proposes for plan a model that does not answer to a schema (recall R2, decision 10)', () => {
		const shapeless = aModel('lab/shapeless', {
			pricing: priced(10_000, 10_000),
			evidence: general(90),
			structure: { schema: false, json: true }
		});
		expect(defaultRoute([shapeless, haiku], 'plan', now)[0]).toBe(shapeless.id);
		expect(profileOf('plan')).toMatchObject({
			needs: [],
			reasoning: 'low',
			maxOutputTokens: 4_096
		});
	});

	it('never proposes a model that cannot use tools and search the web', () => {
		const blind = aModel('lab/blind', { evidence: general(90), search: { supported: false } });
		expect(defaultRoute([blind, haiku], 'reply', now)).toEqual([haiku.id]);
	});

	it('may propose a free model, which sorts cheapest', () => {
		const free = aModel('meta/muse-ember-1.1:free', {
			pricing: priced(0, 0),
			evidence: general(36)
		});
		expect(defaultRoute([muse, free], 'extract', now)).toEqual([free.id, muse.id]);
	});

	it('leaves out a model retiring within 30 days, and keeps one retiring later', () => {
		const soon = aModel('lab/soon', { pricing: priced(10_000, 10_000), retires: '2027-01-10' });
		const later = aModel('lab/later', { pricing: priced(20_000, 20_000), retires: '2027-02-01' });
		expect(defaultRoute([soon, later, haiku], 'reply', now)).toEqual([later.id, haiku.id]);
	});

	it('leaves out an alias of another listed model', () => {
		const latest = aModel('~anthropic/claude-haiku-latest', {
			version: haiku.id,
			pricing: haiku.pricing,
			evidence: general(40)
		});
		expect(defaultRoute([latest, haiku], 'reply', now)).toEqual([haiku.id]);
	});

	it('puts a second maker among the fallbacks when the top three share one', () => {
		const a = (id: string, score: number) =>
			aModel(`lab/${id}`, { pricing: priced(100_000, 1), evidence: general(score) });
		const other = aModel('other/one', { pricing: priced(100_000, 1), evidence: general(10) });
		expect(defaultRoute([a('x', 50), a('y', 40), a('z', 30), other], 'reply', now)).toEqual([
			'lab/x',
			'lab/y',
			'other/one'
		]);
	});

	it('uses any tier when the task has none of its own in the list', () => {
		expect(defaultRoute([sonnet], 'reply', now)).toEqual([sonnet.id]);
		expect(defaultRoute([haiku], 'reason', now)).toEqual([haiku.id]);
	});

	it('proposes nothing from an empty list', () => {
		expect(defaultRoute([], 'reply', now)).toEqual([]);
	});
});

// One agent's settings: its own plan route, and a cap of its own.
const settings: ThinkingSettings = {
	routes: [{ task: 'plan', models: [fast.id] }],
	dailyBudgetMicroUsd: 50_000
};

describe("choosing an agent's models for a task", () => {
	const models = [fast, cheap, big];

	it('starts a new agent on the default routes and a dollar a day', () => {
		expect(defaultSettings).toMatchObject({
			routes: [],
			dailyBudgetMicroUsd: 1_000_000,
			version: 0
		});
		expect(chainFor(defaultSettings, 'reply', models, now)).toEqual(
			defaultRoute(models, 'reply', now).map((id) => models.find((m) => m.id === id))
		);
	});

	it("uses the agent's own route over the default, and the default elsewhere", () => {
		expect(chainFor(settings, 'plan', models, now)).toEqual([fast]);
		expect(ownRoute(settings, 'reply')).toBeUndefined();
	});

	it('routes a kind nobody has routed like a chat reply, at both levels', () => {
		expect(isTaskKind('triage-inbox')).toBe(true);
		const replies = { ...settings, routes: [{ task: 'reply', models: [cheap.id] }] };
		expect(chainFor(replies, 'triage-inbox', models, now)).toEqual([cheap]);
		expect(ownRoute(replies, 'triage-inbox')).toEqual([cheap.id]);
		expect(ownRoute(replies, 'classify')).toBeUndefined();
		expect(profileOf('triage-inbox')).toEqual(profileOf('reply'));
	});

	it('skips a chosen model the provider no longer lists, and the next one answers', () => {
		const chosen = { ...settings, routes: [{ task: 'reply', models: ['gone/model', cheap.id] }] };
		expect(chainFor(chosen, 'reply', models, now)).toEqual([cheap]);
	});

	it('falls back to the default when the provider lists none of the chosen models', () => {
		const chosen = { ...settings, routes: [{ task: 'reply', models: ['gone/model'] }] };
		expect(chainFor(chosen, 'reply', models, now)).toEqual(
			chainFor(defaultSettings, 'reply', models, now)
		);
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

	it('refuses with "no key connected" before looking at money or models', () => {
		expect(route({ ...base, keyConnected: false })).toMatchObject({
			ok: false,
			refusal: { code: 'no_key' }
		});
		expect(route({ ...base, chain: [], keyConnected: false })).toMatchObject({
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

	it("reserves for the model's largest answer when the task's cap is larger", () => {
		const short = aModel('maker/short', {
			maxOutputTokens: 100,
			pricing: priced(1_000_000, 5_000_000)
		});
		// 2,000 in at $1 and 100 out at $5 per Mtok, not 1,000 out.
		expect(route({ ...base, chain: [short] })).toMatchObject({ ok: true, estimate: 2_000 + 500 });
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
	const models = [fast, cheap, big];

	it('accepts listed models and a budget in range', () => {
		expect(checkSettings(settings, models)).toEqual({ ok: true, value: settings });
	});

	it.each([
		[{ ...settings, dailyBudgetMicroUsd: -1 }, 'between $0 and $1,000'],
		[{ ...settings, dailyBudgetMicroUsd: 1.5 }, 'between $0 and $1,000'],
		[
			{ ...settings, routes: [{ task: 'plan', models: ['who/knows'] }] },
			'"who/knows" is not offered by this provider.'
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
		const checked = checkSettings(candidate as ThinkingSettings, models);
		expect(checked.ok).toBe(false);
		if (!checked.ok) expect(checked.problem).toContain(reason);
	});

	it("refuses a model without what the task needs, in the owner's words", () => {
		const shapeless = aModel('lab/shapeless', { structure: { schema: false, json: true } });
		const plan = { ...settings, routes: [{ task: 'plan', models: [shapeless.id] }] };
		needing('plan', ['structured-output'], () => {
			expect(checkSettings(plan, [shapeless])).toEqual({
				ok: false,
				problem: "This model can't answer in the structure plan needs."
			});
		});
		// Recall R2, decision 10: plan itself needs no structure any more.
		expect(checkSettings(plan, [shapeless]).ok).toBe(true);
		const reply = { ...settings, routes: [{ task: 'reply', models: [shapeless.id] }] };
		expect(checkSettings(reply, [shapeless]).ok).toBe(true);
	});

	it('refuses a listed model that cannot use tools and search the web', () => {
		const blind = aModel('lab/blind', { search: { supported: false } });
		const reply = { ...settings, routes: [{ task: 'reply', models: [blind.id] }] };
		expect(checkSettings(reply, [blind])).toMatchObject({ ok: false });
	});

	it('accepts a free model', () => {
		const free = aModel('lab/free', { pricing: priced(0, 0) });
		const extract = { ...settings, routes: [{ task: 'extract', models: [free.id] }] };
		expect(checkSettings(extract, [free]).ok).toBe(true);
	});

	it('keeps a route the owner did not change, even when the provider has dropped its model', () => {
		const kept = { ...settings, routes: [{ task: 'reply', models: ['gone/model'] }] };
		expect(checkSettings(kept, models, kept.routes).ok).toBe(true);
		const changed = { ...kept, routes: [{ task: 'reply', models: ['gone/model', fast.id] }] };
		expect(checkSettings(changed, models, kept.routes).ok).toBe(false);
	});
});

/** Runs `check` while `task` needs `needs`: no task does today, and the rule must still hold. */
function needing(task: KnownTask, needs: ModelCapability[], check: () => void): void {
	const profiles = tasks as Record<KnownTask, TaskProfile>;
	const kept = profiles[task];
	profiles[task] = { ...kept, needs };
	try {
		check();
	} finally {
		profiles[task] = kept;
	}
}
