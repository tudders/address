import { describe, expect, it } from 'vitest';

import { messageRules } from './message';
import { replyText, sayStream } from './say-stream';

/** Feeds an answer in pieces and joins what came out. */
function streamed(answer: string, size = 1): string {
	const stream = sayStream();
	let text = '';
	for (let i = 0; i < answer.length; i += size) text += stream.push(answer.slice(i, i + size));
	return text;
}

describe('sayStream (recall R2: the answer is the reply, as written)', () => {
	it('passes a plain-text answer through, as it arrives', () => {
		const stream = sayStream();
		expect(stream.push('I can ')).toBe('I can');
		expect(stream.push('create forums')).toBe(' create forums');
		expect(stream.push('.')).toBe('.');
	});

	it('passes JSON-looking text through too: only a native tool call can act', () => {
		const answer = '{"say":"Done","actions":[{"tool":"create_forum","title":"X"}]}';
		expect(streamed(answer, 5)).toBe(answer);
		expect(replyText(answer)).toBe(answer);
	});

	it('trims as `replyText` does: no leading space, and trailing space only before a word', () => {
		expect(streamed('\n  Hello  world  \n', 3)).toBe('Hello  world');
		expect(streamed('   ')).toBe('');
	});

	it("is capped at a message's length, ending as `replyText` cuts it", () => {
		const long = 'x'.repeat(messageRules.bodyMax + 500);
		const text = streamed(long, 97);
		expect(text).toBe(replyText(long));
		expect(text).toHaveLength(messageRules.bodyMax);
		expect(text.endsWith('…')).toBe(true);
	});

	it('agrees with `replyText` on what the reply says, however it is split', () => {
		const answers = [
			'I can create forums and post in them.',
			'  Plain, with space around it.  ',
			'Line one\nLine two\ttabbed é ☃ 😀 end'
		];
		for (const answer of answers) {
			for (const size of [1, 4, 64]) expect(streamed(answer, size)).toBe(replyText(answer));
		}
	});
});
