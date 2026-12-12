import { describe, expect, it } from 'vitest';

import { InvalidPostError } from './errors';
import { placeRules } from './place';
import { parsePostDraft, parseThreadDraft } from './thread';

describe('starting a thread', () => {
	it('accepts a title and a body, trimmed', () => {
		expect(parseThreadDraft({ title: ' Tomato blight ', body: ' Help! ' })).toEqual({
			title: 'Tomato blight',
			body: 'Help!'
		});
	});

	it('refuses a thread without a title', () => {
		expect(() => parseThreadDraft({ title: ' ', body: 'Help!' })).toThrow(/needs a title/);
	});

	it('refuses a thread without an opening post', () => {
		expect(() => parseThreadDraft({ title: 'Blight', body: '\n ' })).toThrow(/needs a body/);
	});

	it('refuses a title past the limit', () => {
		expect(() =>
			parseThreadDraft({ title: 'x'.repeat(placeRules.threadTitleMax + 1), body: 'Help!' })
		).toThrow(InvalidPostError);
	});
});

describe('posting a reply', () => {
	it('accepts a body, trimmed, answering nothing in particular', () => {
		expect(parsePostDraft({ body: ' Agreed ' })).toEqual({ body: 'Agreed', replyTo: null });
	});

	it('keeps the post it answers, and treats a blank one as none', () => {
		expect(parsePostDraft({ body: 'Agreed', replyTo: ' post-1 ' }).replyTo).toBe('post-1');
		expect(parsePostDraft({ body: 'Agreed', replyTo: '  ' }).replyTo).toBeNull();
		expect(parsePostDraft({ body: 'Agreed', replyTo: null }).replyTo).toBeNull();
	});

	it('refuses an empty post', () => {
		expect(() => parsePostDraft({ body: '' })).toThrow(InvalidPostError);
	});

	it('accepts a post at the limit and refuses one past it', () => {
		expect(parsePostDraft({ body: 'x'.repeat(placeRules.bodyMax) }).body).toHaveLength(
			placeRules.bodyMax
		);
		expect(() => parsePostDraft({ body: 'x'.repeat(placeRules.bodyMax + 1) })).toThrow(
			InvalidPostError
		);
	});
});

describe('a thread without a title', () => {
	it('takes its title from the first line of the body, cut to the limit', () => {
		expect(parseThreadDraft({ body: '\n  Welcome!  \nSecond line' }).title).toBe('Welcome!');
		expect(parseThreadDraft({ title: null, body: 'x'.repeat(300) }).title).toHaveLength(
			placeRules.threadTitleMax
		);
	});

	it('still refuses a title that was given but left blank', () => {
		expect(() => parseThreadDraft({ title: '  ', body: 'Hello' })).toThrow(InvalidPostError);
	});
});
