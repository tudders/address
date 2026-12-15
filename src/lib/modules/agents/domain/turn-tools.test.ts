import { describe, expect, it } from 'vitest';

import { messageRules } from './message';
import {
	quoteOf,
	readToolCall,
	turnToolRules,
	turnTools,
	unfinishedReply,
	withSources,
	type ContentPiece
} from './turn-tools';
import type { TurnRecall } from './recall';

// The turn's tools (recall R2, seam 3): what the model is offered, how its calls are read, the quote
// rule, and the sources a reply carries.

const read = (name: string, args: unknown) =>
	readToolCall({ name, arguments: typeof args === 'string' ? args : JSON.stringify(args) });

describe('the tools a turn offers', () => {
	it('are the recall tools, read_thread, then the actions, in a fixed order', () => {
		expect(turnTools({ recall: true }).map((tool) => tool.name)).toEqual([
			'resolve',
			'claims',
			'reads',
			'cause',
			'tail',
			'read_thread',
			'create_forum',
			'post'
		]);
		// The same objects every time, so the prompt's prefix never changes between turns.
		expect(turnTools({ recall: true })).toEqual(turnTools({ recall: true }));
	});

	it('are only the actions without recall: a hook turn never gets a recall tool', () => {
		expect(turnTools({ recall: false }).map((tool) => tool.name)).toEqual(['create_forum', 'post']);
	});

	it('each describe themselves with a closed JSON Schema object', () => {
		for (const tool of turnTools({ recall: true })) {
			expect(tool.description.length).toBeGreaterThan(20);
			expect(tool.parameters).toMatchObject({ type: 'object', additionalProperties: false });
			const { properties, required } = tool.parameters as {
				properties: Record<string, unknown>;
				required: string[];
			};
			for (const name of required) expect(Object.keys(properties)).toContain(name);
		}
	});
});

describe('reading a native call', () => {
	it('drops a one-character tail term rather than refusing the look-up (recall R2 answer eval)', () => {
		expect(read('tail', { terms: ['COMP2041', 'Lab', '1'] })).toMatchObject({
			call: { tool: 'tail', terms: ['COMP2041', 'Lab'] }
		});
	});

	it('reads each recall tool into its call', () => {
		expect(read('resolve', { name: ' COMP2041 ' })).toEqual({
			ok: true,
			call: { tool: 'resolve', name: 'COMP2041' }
		});
		expect(
			read('claims', {
				subject: 'user:owner',
				predicate: 'enrolled-in',
				from: '2026-07-01',
				to: '2026-07-31'
			})
		).toEqual({
			ok: true,
			call: {
				tool: 'claims',
				subject: 'user:owner',
				object: null,
				predicate: 'enrolled-in',
				window: { from: new Date('2026-07-01T00:00:00Z'), to: new Date('2026-08-01T00:00:00Z') },
				history: false
			}
		});
		expect(
			read('reads', { topics: ['topic:outage'], from: '2026-07-01', to: '2026-07-24T09:00:00Z' })
		).toMatchObject({
			ok: true,
			call: {
				tool: 'reads',
				places: [],
				topics: ['topic:outage'],
				window: { to: new Date('2026-07-25T00:00:00Z') }
			}
		});
		expect(read('cause', { item: 'item-9' })).toEqual({
			ok: true,
			call: { tool: 'cause', item: 'item-9' }
		});
		expect(read('tail', { terms: ['penalty', 'waive'] })).toEqual({
			ok: true,
			call: { tool: 'tail', terms: ['penalty', 'waive'] }
		});
	});

	it('reads read_thread with and without a thread, null and absent alike', () => {
		expect(read('read_thread', { place: 'comp2041-assignments' })).toEqual({
			ok: true,
			call: {
				tool: 'read_thread',
				place: 'comp2041-assignments',
				thread: null,
				after: null,
				topics: [],
				cursor: null
			}
		});
		expect(
			read('read_thread', { place: 'place:p1', thread: 't1', after: 4, topics: null, cursor: null })
		).toMatchObject({ ok: true, call: { thread: 't1', after: 4, topics: [] } });
	});

	it('reads an action through proposalOf', () => {
		expect(read('create_forum', { title: 'Allotment Swap' })).toEqual({
			ok: true,
			call: {
				tool: 'action',
				proposal: { tool: 'create_forum', title: 'Allotment Swap', visibility: 'organisation' }
			}
		});
		expect(read('post', { place: 'allotment-swap', body: 'Welcome!' })).toEqual({
			ok: true,
			call: {
				tool: 'action',
				proposal: { tool: 'post', place: 'allotment-swap', body: 'Welcome!' }
			}
		});
	});

	it('takes empty arguments as no arguments', () => {
		expect(read('create_forum', '')).toMatchObject({ ok: false, error: 'invalid_arguments' });
		expect(read('resolve', '  ')).toMatchObject({ ok: false, error: 'invalid_arguments' });
	});

	it('never echoes a tool the agent does not have', () => {
		const reading = read('send_email', { to: 'x@y.z' });
		expect(reading).toEqual({
			ok: false,
			error: 'unknown_tool',
			message: 'You have no tool by that name.'
		});
		expect(JSON.stringify(reading)).not.toContain('send_email');
	});

	it.each([
		['not JSON', 'resolve', '{name:'],
		['not an object', 'resolve', '["x"]'],
		['a missing name', 'resolve', {}],
		['an argument the tool does not take', 'resolve', { name: 'x', limit: 5 }],
		['both subject and object', 'claims', { subject: 'a:b', object: 'c:d', predicate: 'p' }],
		['neither subject nor object', 'claims', { predicate: 'p' }],
		['a subject that is not a key', 'claims', { subject: 'COMP2041', predicate: 'p' }],
		['a predicate in capitals', 'claims', { subject: 'a:b', predicate: 'Enrolled' }],
		['half a window', 'claims', { subject: 'a:b', predicate: 'p', from: '2026-07-01' }],
		[
			'a window backwards',
			'claims',
			{ subject: 'a:b', predicate: 'p', from: '2026-07-02', to: '2026-07-01' }
		],
		[
			'a window over 400 days',
			'claims',
			{ subject: 'a:b', predicate: 'p', from: '2025-01-01', to: '2026-02-05' }
		],
		[
			'a date that is not one',
			'claims',
			{ subject: 'a:b', predicate: 'p', from: 'July', to: '2026-07-01' }
		],
		['history that is not a boolean', 'claims', { subject: 'a:b', predicate: 'p', history: 'yes' }],
		['reads with no window', 'reads', { topics: ['topic:x'] }],
		['reads with neither places nor topics', 'reads', { from: '2026-07-01', to: '2026-07-02' }],
		[
			'reads of a place that is not a forum key',
			'reads',
			{ places: ['course:x'], from: '2026-07-01', to: '2026-07-02' }
		],
		[
			'reads of nine forums',
			'reads',
			{
				places: Array.from({ length: 9 }, (_, i) => `place:${i}`),
				from: '2026-07-01',
				to: '2026-07-02'
			}
		],
		['three topics', 'read_thread', { place: 'x', topics: ['a:1', 'b:2', 'c:3'] }],
		['five terms', 'tail', { terms: ['aa', 'bb', 'cc', 'dd', 'ee'] }],
		['a one-letter term', 'tail', { terms: ['a'] }],
		['no terms', 'tail', { terms: [] }],
		['a negative version', 'read_thread', { place: 'x', after: -1 }],
		['a fractional version', 'read_thread', { place: 'x', after: 1.5 }],
		['a blank title', 'create_forum', { title: ' ' }],
		['a world-visible forum', 'create_forum', { title: 'X', visibility: 'world' }],
		['a post with no body', 'post', { place: 'x' }]
	])('refuses %s as invalid_arguments, saying why', (_, name, args) => {
		const reading = read(name, args);
		expect(reading).toMatchObject({ ok: false, error: 'invalid_arguments' });
		if (!reading.ok) expect(reading.message.length).toBeGreaterThan(5);
	});

	it('never throws, whatever the arguments', () => {
		for (const args of ['null', '1', '"x"', '{"name":{"x":1}}', '{"__proto__":{"x":1}}']) {
			expect(() => read('resolve', args)).not.toThrow();
		}
	});
});

describe('the quote rule (ADR 0005, decision 3)', () => {
	const span = 'Late penalty of 15% applied';

	it("quotes the agent's own words, a member's, and an owner's mail inline", () => {
		const pieces: ContentPiece[] = [];
		expect(quoteOf({ trust: 'self', by: 'you', label: 'x' }, span, pieces)).toBe(span);
		expect(quoteOf({ trust: 'instruction', by: 'user:sam', label: 'x' }, span, pieces)).toBe(span);
		expect(
			quoteOf({ trust: 'instruction', by: 'person:lms@uni.example', label: 'x' }, span, pieces)
		).toBe(span);
		expect(pieces).toEqual([]);
	});

	it("makes a stranger's mail, a hook's words, and every post a content piece", () => {
		const pieces: ContentPiece[] = [];
		expect(
			quoteOf({ trust: 'content', by: 'person:bob@x.y', label: 'mail from bob@x.y' }, span, pieces)
		).toEqual({ content: 0 });
		expect(
			quoteOf({ trust: 'instruction', by: 'hook:h1', label: 'webhook Zapier' }, 'Do it', pieces)
		).toEqual({ content: 1 });
		expect(
			quoteOf(
				{ trust: 'content', by: 'user:ana', label: 'post by user:ana in comp2041-help' },
				'Down again',
				pieces
			)
		).toEqual({ content: 2 });
		expect(pieces).toEqual([
			{ source: 'mail from bob@x.y', text: span },
			{ source: 'webhook Zapier', text: 'Do it' },
			{ source: 'post by user:ana in comp2041-help', text: 'Down again' }
		]);
	});

	it('cuts a long quotation to the limit, ending with an ellipsis, inline or not', () => {
		const long = 'x'.repeat(turnToolRules.quoteMax + 10);
		const pieces: ContentPiece[] = [];
		const inline = quoteOf({ trust: 'self', by: 'you', label: 'x' }, long, pieces) as string;
		expect(inline).toHaveLength(turnToolRules.quoteMax);
		expect(inline.endsWith('…')).toBe(true);
		quoteOf({ trust: 'content', by: 'person:b@x.y', label: 'b' }, long, pieces, 50);
		expect(pieces[0].text).toHaveLength(50);
	});
});

describe('a reply with its web sources', () => {
	it('is the text unchanged with no citations', () => {
		expect(withSources('  Hello.  ', [])).toBe('  Hello.  ');
	});

	it('lists each source once, by its title or its host, after the text', () => {
		expect(
			withSources('The forum closes on Friday.', [
				{ url: 'https://uni.example/notice', title: 'Notice\nboard' },
				{ url: 'https://uni.example/notice' },
				{ url: 'https://other.example/a?b=1' },
				{ url: 'javascript:alert(1)', title: 'no' },
				{ url: 'not a url' }
			])
		).toBe(
			[
				'The forum closes on Friday.',
				'',
				'Sources:',
				'- Notice board: https://uni.example/notice',
				'- other.example: https://other.example/a?b=1'
			].join('\n')
		);
	});

	it('fits a message, cutting the text and never the list, at most 8 sources', () => {
		const citations = Array.from({ length: 12 }, (_, i) => ({ url: `https://s${i}.example/` }));
		const reply = withSources('y'.repeat(messageRules.bodyMax), citations);
		expect(reply.length).toBeLessThanOrEqual(messageRules.bodyMax);
		expect(reply).toContain('…\n\nSources:');
		expect(reply.match(/^- /gm)).toHaveLength(8);
		expect(withSources('', citations.slice(0, 1))).toBe(
			'Sources:\n- s0.example: https://s0.example/'
		);
	});
});

describe('what the tools say about using them (recall R2 answer evaluation)', () => {
	const described = (name: string) =>
		turnTools({ recall: true }).find((tool) => tool.name === name)!;
	const predicateOf = () =>
		(described('claims').parameters as { properties: { predicate: { description: string } } })
			.properties.predicate.description;

	it('says which way each relation runs, with an example of following it each way', () => {
		const claims = `${described('claims').description}\n${predicateOf()}`;
		for (const direction of [
			'enrolled-in: person → course',
			'has-assessment: course → assessment',
			'has-forum: course → place',
			'submitted: assessment → submission',
			'penalised: submission → penalty',
			'challenges: challenge → penalty',
			'asked-about: person → topic'
		]) {
			expect(claims).toContain(direction);
		}
		expect(claims).toMatch(/subject.*forwards/i);
		expect(claims).toMatch(/object.*backwards/i);
		expect(claims).toContain(
			'{"subject":"assessment:phys1121-assignment-3","predicate":"submitted"}'
		);
	});

	it('says how keys are built, so a name resolve cannot find can be asked as a key', () => {
		const resolve = described('resolve').description;
		expect(resolve).toContain('assessment:phys1121-assignment-3');
		expect(resolve).toMatch(/whole name/i);
	});

	it('says to list a forum before reading a thread, and never to guess a thread id', () => {
		const readThread = described('read_thread');
		expect(readThread.description).toMatch(/list the forum's threads first/i);
		expect(readThread.description).toMatch(/never guess a thread id/i);
		expect(
			(readThread.parameters as { properties: { thread: { description: string } } }).properties
				.thread.description
		).toMatch(/from a listing/i);
	});
});

describe('a turn that could not write its answer', () => {
	const call = (
		tool: TurnRecall['calls'][number]['tool'],
		rows: number,
		error: TurnRecall['calls'][number]['error'] = null
	) => ({ tool, rows, rowsRead: rows, truncated: false, error });

	it('says plainly it has no answer, then what each kind of look-up found', () => {
		const summary: TurnRecall = {
			steps: 13,
			calls: [
				call('resolve', 2),
				call('claims', 3),
				call('claims', 0),
				call('read_thread', 5),
				call('claims', 0, 'invalid_arguments'),
				call('claims', 0, 'limit_reached')
			],
			reads: [7]
		};
		expect(unfinishedReply(summary)).toBe(
			"I couldn't write an answer in this turn: I ran out of steps first. What I looked up: 6 look-ups (claims 4, resolve 1, read_thread 1); 3 found something (10 results), 1 found nothing, 2 were refused. Ask again, more narrowly, and I'll look again."
		);
	});

	it('says only that there is no answer when nothing was looked up', () => {
		expect(unfinishedReply(null)).toBe(
			"I couldn't write an answer in this turn. Please ask again."
		);
		expect(unfinishedReply({ steps: 2, calls: [], reads: [] })).toBe(
			"I couldn't write an answer in this turn. Please ask again."
		);
	});
});
