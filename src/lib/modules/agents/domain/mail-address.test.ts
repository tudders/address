import { describe, expect, it } from 'vitest';

import { InvalidAddressRequestError } from './errors';
import {
	addressTarget,
	admits,
	localPartFor,
	ownerAddressRequest,
	parseIssueRequest,
	type IssuedAddress
} from './mail-address';

const zeros = (length: number) => new Uint8Array(length);

function address(overrides: Partial<IssuedAddress> = {}): IssuedAddress {
	return {
		id: 'a1',
		localPart: 'scout.0000000000000000',
		givenTo: 'list:gardening',
		label: null,
		policy: { accept: 'anyone' },
		until: null,
		issuedAt: new Date('2026-12-09T00:00:00Z'),
		revokedAt: null,
		...overrides
	};
}

describe('issued local parts', () => {
	it('is a readable prefix from the name and 16 random characters', () => {
		expect(localPartFor('Scout', zeros)).toBe('scout.0000000000000000');
		expect(localPartFor('Scout')).toMatch(/^scout\.[0-9a-hjkmnp-tv-z]{16}$/);
	});

	it('makes the prefix safe for any name, and never empty', () => {
		expect(localPartFor('Héloïse & Co.', zeros)).toBe('heloise-co.0000000000000000');
		expect(localPartFor('!!!', zeros)).toBe('agent.0000000000000000');
		expect(localPartFor('a'.repeat(80), zeros).split('.')[0]).toHaveLength(24);
	});

	it('gives two addresses for the same agent different local parts', () => {
		expect(localPartFor('Scout')).not.toBe(localPartFor('Scout'));
	});

	it('names each address under its agent', () => {
		expect(addressTarget('01jf8xq3m7k2v9t4h6w0r5n8cd', 'a1')).toBe(
			'agent:01jf8xq3m7k2v9t4h6w0r5n8cd/address/a1'
		);
	});
});

describe('issuing an address', () => {
	it('gives the owner an address anyone may write to', () => {
		expect(ownerAddressRequest('u1')).toEqual({
			givenTo: 'user:u1',
			label: 'Owner',
			policy: { accept: 'anyone' },
			until: null
		});
	});

	it('reads who it is for, on what terms, and until when', () => {
		expect(
			parseIssueRequest({
				givenTo: ' list:gardening ',
				accept: 'sender',
				sender: ' News@Example.COM ',
				until: '2027-01-31'
			})
		).toEqual({
			givenTo: 'list:gardening',
			label: null,
			policy: { accept: 'sender', sender: 'news@example.com' },
			until: new Date('2027-01-31')
		});
	});

	it.each([
		[{}, /givenTo/],
		[{ givenTo: 'x', accept: 'everyone' }, /anyone/],
		[{ givenTo: 'x', accept: 'sender' }, /needs that sender/],
		[{ givenTo: 'x', until: 'next week' }, /until is a date/]
	])('refuses %j', (input, message) => {
		expect(() => parseIssueRequest(input)).toThrow(InvalidAddressRequestError);
		expect(() => parseIssueRequest(input)).toThrow(message);
	});
});

describe('admitting mail', () => {
	const at = new Date('2026-12-10T00:00:00Z');

	it('takes mail from anyone at an open address', () => {
		expect(admits(address(), 'stranger@example.com', at, false)).toEqual({ ok: true });
	});

	it('turns mail away once the address is revoked', () => {
		expect(
			admits(address({ revokedAt: new Date('2026-12-09T12:00:00Z') }), 'a@b.c', at, true)
		).toEqual({
			ok: false,
			reason: 'revoked'
		});
	});

	it('turns mail away after the address expires', () => {
		expect(admits(address({ until: new Date('2026-12-09T23:59:59Z') }), 'a@b.c', at, true)).toEqual(
			{
				ok: false,
				reason: 'expired'
			}
		);
	});

	it('takes mail only from the one sender an address was given to', () => {
		const forOne = address({ policy: { accept: 'sender', sender: 'news@example.com' } });
		expect(admits(forOne, 'News@Example.com', at, true)).toEqual({ ok: true });
		expect(admits(forOne, 'other@example.com', at, true)).toEqual({ ok: false, reason: 'sender' });
		expect(admits(forOne, null, at, true)).toEqual({ ok: false, reason: 'sender' });
	});

	it('takes that sender only when the receiving server vouched for them', () => {
		const forOne = address({ policy: { accept: 'sender', sender: 'news@example.com' } });
		expect(admits(forOne, 'news@example.com', at, false)).toEqual({ ok: false, reason: 'sender' });
	});
});
