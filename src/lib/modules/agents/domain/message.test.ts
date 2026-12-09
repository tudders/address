import { describe, expect, it } from 'vitest';

import { InvalidMessageError } from './errors';
import { isSettled, messageRules, messageTarget, parseMessageDraft } from './message';

describe('a message to an agent', () => {
	it('keeps the body trimmed and the client id as sent', () => {
		expect(parseMessageDraft({ body: '  Find me an allotment forum \n', clientId: 'c-1' })).toEqual(
			{
				body: 'Find me an allotment forum',
				clientId: 'c-1'
			}
		);
	});

	it('refuses an empty body', () => {
		expect(() => parseMessageDraft({ body: '   ', clientId: 'c-1' })).toThrow(InvalidMessageError);
	});

	it('accepts a body at the limit and refuses one past it', () => {
		const atLimit = 'x'.repeat(messageRules.bodyMax);
		expect(parseMessageDraft({ body: atLimit, clientId: 'c-1' }).body).toHaveLength(
			messageRules.bodyMax
		);
		expect(() => parseMessageDraft({ body: `${atLimit}x`, clientId: 'c-1' })).toThrow(/at most/);
	});

	it.each(['', 'has space', 'x'.repeat(messageRules.clientIdMax + 1), 'naïve'])(
		'refuses the client id %j',
		(clientId) => {
			expect(() => parseMessageDraft({ body: 'hi', clientId })).toThrow(InvalidMessageError);
		}
	);

	it('accepts a UUID as a client id', () => {
		const clientId = crypto.randomUUID();
		expect(parseMessageDraft({ body: 'hi', clientId }).clientId).toBe(clientId);
	});

	it('is addressed inside the agent', () => {
		expect(messageTarget('scout', 'm1')).toBe('agent:scout/message/m1');
	});

	it('is settled once answered, refused, or failed', () => {
		expect(isSettled('delivered')).toBe(false);
		expect(isSettled('thinking')).toBe(false);
		expect(isSettled('answered')).toBe(true);
		expect(isSettled('refused')).toBe(true);
		expect(isSettled('failed')).toBe(true);
	});
});
