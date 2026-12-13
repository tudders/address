import { describe, expect, it } from 'vitest';

import { messageRules } from './message';
import { parseAnswer } from './proposal';
import { sayStream } from './say-stream';

/** Feeds an answer in pieces and joins what came out. */
function streamed(answer: string, size = 1): { text: string; mode: string | null } {
	const stream = sayStream();
	let text = '';
	for (let i = 0; i < answer.length; i += size) text += stream.push(answer.slice(i, i + size));
	return { text, mode: stream.mode };
}

const forum =
	'{"say":"Creating the forum Allotment Swap.","actions":[{"tool":"create_forum","title":"Allotment Swap","visibility":"organisation"}]}';

describe('sayStream', () => {
	it('yields only the reply of a JSON answer, never a brace, a key, or the tool call', () => {
		for (const size of [1, 3, 7, forum.length]) {
			expect(streamed(forum, size)).toEqual({
				text: 'Creating the forum Allotment Swap.',
				mode: 'json'
			});
		}
	});

	it('yields the words as they arrive, not at the end', () => {
		const stream = sayStream();
		expect(stream.mode).toBeNull();
		expect(stream.push('{"say":"Crea')).toBe('Crea');
		expect(stream.mode).toBe('json');
		expect(stream.push('ting the')).toBe('ting the');
		expect(stream.push(' forum')).toBe(' forum');
		expect(stream.push('.","actions":[{"tool":"create_forum","title":"X"}]}')).toBe('.');
	});

	it('passes a plain-text answer through', () => {
		expect(streamed('I can create forums and post in them.', 4)).toEqual({
			text: 'I can create forums and post in them.',
			mode: 'text'
		});
	});

	it('decides the mode by the first character that is not space', () => {
		expect(streamed('  \n {"say":"Hi"}').mode).toBe('json');
		expect(streamed('  \n Hi').mode).toBe('text');
		expect(streamed('   ').mode).toBeNull();
	});

	it('decodes escapes, whichever way they are split', () => {
		const say = 'Line one\nShe said "hi" \\ / tab\there é ☃ 😀 end';
		const answer = JSON.stringify({ say, actions: [] }).replace('é', '\\u00e9');
		const escaped = answer.replace('😀', '\\ud83d\\ude00').replace('☃', '\\u2603');
		for (const size of [1, 2, 5, 11]) {
			expect(streamed(answer, size).text).toBe(say);
			expect(streamed(escaped, size).text).toBe(say);
		}
	});

	it('never ends a piece on half of an escaped surrogate pair', () => {
		const stream = sayStream();
		expect(stream.push('{"say":"a\\ud83d')).toBe('a');
		expect(stream.push('\\ude00b"}')).toBe('😀b');
	});

	it('finds `say` after other keys, and ignores a nested or later `say`', () => {
		expect(
			streamed('{"actions":[{"tool":"post","say":"no","body":"{\\"say\\":\\"no\\"}"}],"say":"yes"}')
				.text
		).toBe('yes');
		expect(streamed('{"meta":{"say":"no"},"say":"yes","say":"again"}').text).toBe('yes');
		expect(streamed('{"says":"no","say" : "yes"}').text).toBe('yes');
	});

	it('says nothing when `say` is not a string', () => {
		expect(streamed('{"say":12,"actions":[]}').text).toBe('');
		expect(streamed('{"say":{"text":"no"},"other":"no"}').text).toBe('');
		expect(streamed('{"say":["no"]}').text).toBe('');
		expect(streamed('{"say":null,"x":"no"}').text).toBe('');
	});

	it('reads a fenced JSON answer as `parseAnswer` does', () => {
		for (const fenced of [
			'```json\n{"say":"Hello there"}\n```',
			'```\n{"say":"Hello there"}\n```',
			'```{"say":"Hello there"}```'
		]) {
			expect(parseAnswer(fenced).say).toBe('Hello there');
			expect(streamed(fenced, 2)).toEqual({ text: 'Hello there', mode: 'json' });
		}
	});

	it('passes through a fence that does not hold JSON', () => {
		expect(streamed('`code` is fine').text).toBe('`code` is fine');
		expect(streamed('```js\nlet a;\n```', 3)).toMatchObject({ mode: 'text' });
		expect(streamed('```js\nlet a;\n```', 3).text).toContain('let a;');
	});

	it('trims as `parseAnswer` does: no leading space, and trailing space only before a word', () => {
		expect(streamed('{"say":"  Hello  world  "}').text).toBe('Hello  world');
		expect(streamed('\n  Hello world  \n', 3).text).toBe('Hello world');
		const stream = sayStream();
		expect(stream.push('Hello ')).toBe('Hello');
		expect(stream.push('world')).toBe(' world');
	});

	it("is capped at a message's length, ending as `parseAnswer` cuts it", () => {
		const long = 'x'.repeat(messageRules.bodyMax + 500);
		for (const answer of [long, JSON.stringify({ say: long })]) {
			const { text } = streamed(answer, 97);
			expect(text).toBe(parseAnswer(answer).say);
			expect(text).toHaveLength(messageRules.bodyMax);
			expect(text.endsWith('…')).toBe(true);
		}
		const exact = 'y'.repeat(messageRules.bodyMax);
		expect(streamed(JSON.stringify({ say: exact }), 50).text).toBe(exact);
	});

	it('agrees with `parseAnswer` on what the reply says', () => {
		const answers = [
			forum,
			'{"say":"Posted in Allotment Swap.","actions":[{"tool":"post","place":"Allotment Swap","body":"Welcome!"}]}',
			'{ "say" : "Nothing to do.\\nReally." , "actions" : [] }',
			'I can create forums and post in them.',
			'  Plain, with space around it.  '
		];
		for (const answer of answers) {
			for (const size of [1, 4, 64]) {
				expect(streamed(answer, size).text).toBe(parseAnswer(answer).say);
			}
		}
	});
});
