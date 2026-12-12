import { describe, expect, it } from 'vitest';

import { InvalidArrivalError, InvalidHookRequestError } from './errors';
import {
	hookAuthor,
	hookCapReason,
	hookTarget,
	newHookId,
	parseHookIssue,
	readHookDelivery
} from './hook';

describe('reading a verified webhook payload', () => {
	it('takes id, source, subject, and text, and keeps every other field', () => {
		expect(
			readHookDelivery(
				JSON.stringify({
					id: 'evt_1',
					type: 'instruction',
					source: 'Zapier',
					subject: 'Welcome',
					text: 'Post a welcome message in place:allotment-swap',
					priority: 2
				})
			)
		).toEqual({
			author: 'hook:zapier',
			externalId: 'evt_1',
			subject: 'Welcome',
			body: 'Post a welcome message in place:allotment-swap',
			meta: { type: 'instruction', priority: 2, source: 'Zapier' }
		});
	});

	it('stores the whole payload as the body when there is no text', () => {
		const payload = JSON.stringify({ type: 'ping', value: 42 });
		expect(readHookDelivery(payload)).toEqual({
			author: 'hook:default',
			externalId: null,
			subject: null,
			body: payload,
			meta: { type: 'ping' }
		});
	});

	it('takes a body that is not JSON as text', () => {
		expect(readHookDelivery('plain words')).toMatchObject({
			author: 'hook:default',
			body: 'plain words'
		});
	});

	it('refuses an empty or oversized payload, and an overlong id', () => {
		expect(() => readHookDelivery('  ')).toThrow(InvalidArrivalError);
		expect(() => readHookDelivery('x'.repeat(64 * 1024 + 1))).toThrow(/at most 64 KiB/);
		expect(() => readHookDelivery(JSON.stringify({ id: 'x'.repeat(129) }))).toThrow(
			InvalidArrivalError
		);
	});
});

describe('a request to issue a hook (stage 7)', () => {
	it('is content by default, with no tools, places, or cap', () => {
		expect(parseHookIssue({ givenTo: '  Contact form ' })).toEqual({
			givenTo: 'Contact form',
			label: null,
			trust: 'content',
			tools: [],
			places: [],
			dailyTurns: null
		});
	});

	it('takes an instruction hook with its tools, places, and a cap of 20 by default', () => {
		expect(
			parseHookIssue({
				givenTo: 'Zapier: allotment form',
				label: 'Zapier',
				trust: 'instruction',
				tools: ['post', 'post'],
				places: 'allotment-swap, seed-library'
			})
		).toEqual({
			givenTo: 'Zapier: allotment form',
			label: 'Zapier',
			trust: 'instruction',
			tools: ['post'],
			places: ['allotment-swap', 'seed-library'],
			dailyTurns: 20
		});
		expect(
			parseHookIssue({ givenTo: 'x', trust: 'instruction', tools: ['create_forum'], dailyTurns: 2 })
		).toMatchObject({ tools: ['create_forum'], places: [], dailyTurns: 2 });
	});

	it.each([
		['no givenTo', {}],
		['an unknown trust', { givenTo: 'x', trust: 'admin' }],
		['a content hook with tools', { givenTo: 'x', tools: ['post'] }],
		['a content hook with a cap', { givenTo: 'x', dailyTurns: 5 }],
		['an instruction hook with no tools', { givenTo: 'x', trust: 'instruction' }],
		['a tool no hook may ask for', { givenTo: 'x', trust: 'instruction', tools: ['delete'] }],
		['a post with no places', { givenTo: 'x', trust: 'instruction', tools: ['post'] }],
		[
			'more than ten places',
			{
				givenTo: 'x',
				trust: 'instruction',
				tools: ['post'],
				places: Array.from({ length: 11 }, (_, i) => `p${i}`)
			}
		],
		['a cap of 0', { givenTo: 'x', trust: 'instruction', tools: ['create_forum'], dailyTurns: 0 }],
		[
			'a cap over 100',
			{ givenTo: 'x', trust: 'instruction', tools: ['create_forum'], dailyTurns: 101 }
		],
		['an overlong givenTo', { givenTo: 'x'.repeat(201) }]
	])('refuses %s', (_, input) => {
		expect(() => parseHookIssue(input)).toThrow(InvalidHookRequestError);
	});

	it('names a hook by its id: its receipts, its author, its cap', () => {
		expect(hookTarget('agent-1', 'h1')).toBe('agent:agent-1/hook/h1');
		expect(hookAuthor({ id: 'h1' })).toBe('hook:h1');
		expect(hookCapReason(2)).toBe('This webhook has started its 2 turns for today.');
		expect(newHookId()).toMatch(/^[0-9a-hjkmnp-tv-z]{16}$/);
	});
});
