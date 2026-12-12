import { describe, expect, it } from 'vitest';

import { InvalidInboxQueryError } from './errors';
import {
	ftsQueryOf,
	hookKey,
	itemIdOf,
	mentionsIn,
	parseInboxQuery,
	personKey,
	phoneKey,
	previewOf,
	trustOf
} from './item';

describe('who may instruct an agent', () => {
	const owners = ['Owner@Example.com'];

	it("is the owner's session", () => {
		expect(trustOf({ kind: 'owner-session' })).toBe('instruction');
	});

	it("is the owner's verified address, on mail the receiving server vouched for", () => {
		expect(
			trustOf({
				kind: 'email',
				from: 'owner@example.com',
				authenticated: true,
				ownerAddresses: owners
			})
		).toBe('instruction');
	});

	it("is never the owner's address on mail nobody vouched for: From is easy to forge", () => {
		expect(
			trustOf({
				kind: 'email',
				from: 'owner@example.com',
				authenticated: false,
				ownerAddresses: owners
			})
		).toBe('content');
	});

	it('is never a stranger, however authenticated', () => {
		expect(
			trustOf({
				kind: 'email',
				from: 'stranger@example.com',
				authenticated: true,
				ownerAddresses: owners
			})
		).toBe('content');
	});

	it("is a webhook signed with the agent's own secret, and nothing unsigned", () => {
		expect(trustOf({ kind: 'hook', signatureValid: true })).toBe('instruction');
		expect(trustOf({ kind: 'hook', signatureValid: false })).toBe('content');
	});

	it('is a verified caller only, and never the agent itself or anything unknown', () => {
		expect(trustOf({ kind: 'voice', callerVerified: true })).toBe('instruction');
		expect(trustOf({ kind: 'voice', callerVerified: false })).toBe('content');
		expect(trustOf({ kind: 'self' })).toBe('self');
		expect(trustOf({ kind: 'unknown' })).toBe('content');
	});
});

describe('canonical keys', () => {
	it('name one person one way, whatever the case', () => {
		expect(personKey(' Bob@Example.COM ')).toBe('person:bob@example.com');
	});

	it('take a webhook source as a slug, or default', () => {
		expect(hookKey('GitHub')).toBe('hook:github');
		expect(hookKey('has spaces')).toBe('hook:default');
		expect(hookKey(null)).toBe('hook:default');
	});

	it('keep only the digits and plus of a phone number', () => {
		expect(phoneKey('+44 (20) 7946-0000')).toBe('phone:+442079460000');
	});
});

describe('mentions', () => {
	it('are the canonical keys and addresses an item names outright', () => {
		expect(
			mentionsIn(
				'Ask agent:01m9dg51rbfpnpkgmptc3wxkxv to post in place:allotment-swap, cc Carol@Example.org.'
			)
		).toEqual([
			'agent:01m9dg51rbfpnpkgmptc3wxkxv',
			'place:allotment-swap',
			'person:carol@example.org'
		]);
	});

	it('are not an agent named the old way, by a handle', () => {
		expect(mentionsIn('Ask agent:scout.')).toEqual([]);
	});

	it('are nothing in plain prose', () => {
		expect(mentionsIn('Bob said the agent would place it.')).toEqual([]);
	});
});

describe('search', () => {
	it('quotes every word so nothing typed is an operator, and the last is a prefix', () => {
		expect(ftsQueryOf('allotment "forum" OR NEAR(x')).toBe('"allotment" "forum" "OR" "NEAR" "x"*');
	});

	it('has nothing to search in punctuation alone', () => {
		expect(ftsQueryOf('"*()')).toBeNull();
	});

	it('refuses a query with nothing searchable, or a malformed filter', () => {
		expect(() => parseInboxQuery({ q: '***', limit: 10 })).toThrow(InvalidInboxQueryError);
		expect(() => parseInboxQuery({ author: 'bob', limit: 10 })).toThrow(InvalidInboxQueryError);
		expect(() => parseInboxQuery({ channel: 'E-Mail!', limit: 10 })).toThrow(
			InvalidInboxQueryError
		);
		expect(() => parseInboxQuery({ q: 'x'.repeat(201), limit: 10 })).toThrow(
			InvalidInboxQueryError
		);
	});

	it('normalises a person filter and treats blanks as absent', () => {
		expect(
			parseInboxQuery({ q: ' ', author: 'person:Bob@Example.com', channel: '', limit: 10 })
		).toEqual({
			q: null,
			channel: null,
			author: 'person:bob@example.com',
			locale: null,
			before: null,
			limit: 10
		});
	});
});

describe('a preview', () => {
	it('is one line, cut with an ellipsis', () => {
		const preview = previewOf(`Hello\n\n${'word '.repeat(100)}`);
		expect(preview.startsWith('Hello word')).toBe(true);
		expect(preview).toHaveLength(280);
		expect(preview.endsWith('…')).toBe(true);
	});
});

describe('derived item ids (stage 9)', () => {
	it('is the same for the same author and sender id, so a redelivery finds the item', async () => {
		expect(await itemIdOf('user:sam', 'c-1')).toBe(await itemIdOf('user:sam', 'c-1'));
	});

	it('is 26 lowercase Crockford base32 characters, the shape of every other id', async () => {
		expect(await itemIdOf('person:bob@example.com', '<m1@example.com>')).toMatch(
			/^[0-9a-hjkmnp-tv-z]{26}$/
		);
	});

	it("is scoped to its author: two senders' same id is two items", async () => {
		expect(await itemIdOf('user:sam', 'c-1')).not.toBe(await itemIdOf('user:alice', 'c-1'));
	});

	it('cannot be forged by moving characters between the author and the id', async () => {
		expect(await itemIdOf('user:a', 'bc')).not.toBe(await itemIdOf('user:ab', 'c'));
	});

	it('is the first 130 bits of SHA-256 over the author, a NUL, and the sender id', async () => {
		const digest = new Uint8Array(
			await crypto.subtle.digest('SHA-256', new TextEncoder().encode('user:sam\u0000c-1'))
		);
		const bits = [...digest].map((byte) => byte.toString(2).padStart(8, '0')).join('');
		const alphabet = '0123456789abcdefghjkmnpqrstvwxyz';
		const expected = Array.from({ length: 26 }, (_, i) =>
			alphabet.charAt(parseInt(bits.slice(i * 5, i * 5 + 5), 2))
		).join('');
		expect(await itemIdOf('user:sam', 'c-1')).toBe(expected);
	});
});
