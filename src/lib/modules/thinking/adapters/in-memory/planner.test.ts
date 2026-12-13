import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ModelProfile } from '../../domain/model';
import type { ModelRequest } from '../../ports/model-gateway';
import { scriptedPlanner } from './planner';
import { withRehearsal } from './rehearsal';

const haiku: ModelProfile = {
	id: 'anthropic/claude-haiku-5.5',
	name: 'Claude Haiku 5.5',
	host: 'openrouter',
	maker: 'anthropic',
	contextWindow: 1_000_000,
	maxOutputTokens: 128_000,
	capabilities: ['tools'],
	pricing: { input: 100_000, output: 500_000, cachedInput: 10_000, cacheWrite: 125_000 }
};

function asked(said: string, task = 'plan'): ModelRequest {
	return {
		organizationId: 'org-1',
		trace: { agent: 'scout', task, causeId: 'message-1' },
		model: haiku,
		key: null,
		messages: [
			{ role: 'system', content: 'You are Scout. Answer with JSON { say, actions }.' },
			{ role: 'user', content: 'What can you do?' },
			{ role: 'assistant', content: 'I can create forums and post in them.' },
			{ role: 'user', content: said }
		],
		maxOutputTokens: 4_096,
		requestId: 'r-1'
	};
}

const answerTo = (said: string) => {
	const answer = scriptedPlanner(asked(said));
	if ('kind' in answer) throw new Error('expected an answer');
	return answer.text;
};

describe('the scripted planner', () => {
	it('proposes an organisation forum in the answer shape a real model is asked for', () => {
		expect(JSON.parse(answerTo('Create a forum called Allotment Swap'))).toEqual({
			say: 'Creating the forum Allotment Swap.',
			actions: [{ tool: 'create_forum', title: 'Allotment Swap', visibility: 'organisation' }]
		});
	});

	it('proposes a public forum when asked for one', () => {
		expect(JSON.parse(answerTo('Create a public forum called "Seed Library".'))).toMatchObject({
			actions: [{ tool: 'create_forum', title: 'Seed Library', visibility: 'public' }]
		});
	});

	it('proposes a post, keeping the body exactly as written', () => {
		expect(JSON.parse(answerTo('Post "Welcome!  All welcome." in Allotment Swap'))).toEqual({
			say: 'Posting in Allotment Swap.',
			actions: [{ tool: 'post', place: 'Allotment Swap', body: 'Welcome!  All welcome.' }]
		});
	});

	it('finds the instruction under a mail or webhook header (agents stage 7)', () => {
		expect(
			JSON.parse(
				answerTo('From: sam@example.com\nSubject: Forum\n\nCreate a forum called Bulb Swap')
			)
		).toMatchObject({ actions: [{ tool: 'create_forum', title: 'Bulb Swap' }] });
		expect(
			JSON.parse(answerTo('Webhook "Zapier: form"\n\nPost "Welcome!" in allotment-swap'))
		).toMatchObject({ actions: [{ tool: 'post', place: 'allotment-swap', body: 'Welcome!' }] });
	});

	it('answers anything else as a rehearsal, in plain text that never acts', () => {
		const text = answerTo('What can you do?');
		expect(text).toMatch(/^\(Rehearsal: no model was called\.\)/);
		expect(() => JSON.parse(text)).toThrow();
	});
});

describe('the rehearsal gateway', () => {
	const real = {
		host: 'openrouter',
		complete: async () => {
			throw new Error('the real model must not be called without a key');
		}
	};

	it('plans with the scripted planner, and replies as before', async () => {
		const gateway = withRehearsal(real);
		const planned = await gateway.complete(asked('Create a forum called Allotment Swap'));
		expect(planned).toMatchObject({ ok: true, servedBy: haiku.id });
		if (planned.ok) expect(JSON.parse(planned.text).actions).toHaveLength(1);

		const replied = await gateway.complete(asked('Create a forum called Allotment Swap', 'reply'));
		expect(replied.ok && replied.text).toMatch(/^\(Rehearsal/);
	});

	describe('paced (agents stage 8)', () => {
		afterEach(() => vi.useRealTimers());

		it('says the same words, a word at a time, and still reads under a mail header', async () => {
			vi.useFakeTimers();
			const gateway = withRehearsal(real, { paceMs: 40 });
			const heard: { at: number; word: string }[] = [];
			const started = Date.now();

			const answering = gateway.complete({
				...asked('From: sam@example.com\nSubject: Forum\n\nCreate a forum called Bulb Swap'),
				onText: (word) => heard.push({ at: Date.now() - started, word })
			});
			await vi.runAllTimersAsync();
			const planned = await answering;

			if (!planned.ok) throw new Error('expected an answer');
			expect(JSON.parse(planned.text)).toEqual({
				say: 'Creating the forum Bulb Swap.',
				actions: [{ tool: 'create_forum', title: 'Bulb Swap', visibility: 'organisation' }]
			});
			// What was streamed is exactly what was answered, 40 ms a word.
			expect(heard.map((entry) => entry.word).join('')).toBe(planned.text);
			expect(heard.length).toBeGreaterThan(3);
			expect(heard.map((entry) => entry.at)).toEqual(heard.map((_, index) => index * 40));
		});

		it('reads under a webhook header too', async () => {
			vi.useFakeTimers();
			const heard: string[] = [];
			const answering = withRehearsal(real, { paceMs: 40 }).complete({
				...asked('Webhook "Zapier: form"\n\nPost "Welcome!" in allotment-swap'),
				onText: (word) => heard.push(word)
			});
			await vi.runAllTimersAsync();
			const planned = await answering;

			if (!planned.ok) throw new Error('expected an answer');
			expect(JSON.parse(planned.text)).toMatchObject({
				actions: [{ tool: 'post', place: 'allotment-swap', body: 'Welcome!' }]
			});
			expect(heard.join('')).toBe(planned.text);
		});

		it('does not wait at all when nobody listens', async () => {
			vi.useFakeTimers();
			const planned = await withRehearsal(real, { paceMs: 40 }).complete(asked('What can you do?'));
			expect(planned.ok).toBe(true);
			expect(vi.getTimerCount()).toBe(0);
		});

		it('has no delay by default', async () => {
			vi.useFakeTimers();
			const heard: string[] = [];
			const planned = await withRehearsal(real).complete({
				...asked('What can you do?'),
				onText: (word) => heard.push(word)
			});
			expect(planned.ok && heard.join('')).toBe(planned.ok && planned.text);
			expect(vi.getTimerCount()).toBe(0);
		});
	});
});
