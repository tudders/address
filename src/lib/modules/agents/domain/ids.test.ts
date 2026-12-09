import { describe, expect, it } from 'vitest';

import { isAgentId, monotonicIds, newAgentId, randomToken } from './ids';

const fixed = (byte: number) => (length: number) => new Uint8Array(length).fill(byte);

describe('agent ids', () => {
	it('is 26 lowercase base32 characters with no i, l, o, or u', () => {
		const id = newAgentId();
		expect(id).toMatch(/^[0-9a-hjkmnp-tv-z]{26}$/);
		expect(isAgentId(id)).toBe(true);
	});

	it('sorts by birth, so index inserts stay local', () => {
		const earlier = newAgentId(1_700_000_000_000, fixed(255));
		const later = newAgentId(1_700_000_000_001, fixed(0));
		expect(earlier < later).toBe(true);
	});

	it('differs between two births in the same millisecond, with nothing checked', () => {
		const at = Date.now();
		const ids = new Set(Array.from({ length: 1000 }, () => newAgentId(at)));
		expect(ids.size).toBe(1000);
	});

	it('is deterministic given the clock and the random bytes', () => {
		expect(newAgentId(0, fixed(0))).toBe('0'.repeat(26));
		expect(newAgentId(0, fixed(255))).toBe(`${'0'.repeat(10)}${'z'.repeat(16)}`);
	});

	it.each(['scout', '01JF8XQ3M7K2V9T4H6W0R5N8CD', '01jf8xq3m7k2v9t4h6w0r5n8c', 'u'.repeat(26), ''])(
		'is not %j',
		(value) => {
			expect(isAgentId(value)).toBe(false);
		}
	);
});

describe('random tokens', () => {
	it('has the length asked for, five bits per character', () => {
		expect(randomToken(16)).toHaveLength(16);
		expect(randomToken(16, fixed(255))).toBe('z'.repeat(16));
	});
});

describe('monotonic ids', () => {
	it('sorts in the order made, even within one millisecond', () => {
		let now = 1_700_000_000_000;
		const next = monotonicIds(() => now, fixed(0));
		const made = [next(), next(), next()];
		now += 1;
		made.push(next());
		expect([...made].sort()).toEqual(made);
		expect(new Set(made).size).toBe(4);
	});
});
