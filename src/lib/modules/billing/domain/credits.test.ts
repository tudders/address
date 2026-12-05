import { describe, expect, it } from 'vitest';

import { creditBalance, grant, spend } from './credits';
import { InsufficientCreditsError } from './errors';

const at = new Date('2026-07-01T00:00:00Z');

describe('credit ledger', () => {
	it('folds a balance from the deltas', () => {
		const balance = creditBalance([
			{ delta: 1000, reason: 'purchase:credits-1k', createdAt: at },
			{ delta: -250, reason: 'export:csv', createdAt: at },
			{ delta: -50, reason: 'export:csv', createdAt: at }
		]);

		expect(balance).toBe(700);
	});

	it('treats an empty ledger as zero', () => {
		expect(creditBalance([])).toBe(0);
	});

	it('returns a negative delta to append when spending', () => {
		expect(spend(1000, 250, 'export:csv')).toMatchObject({ delta: -250, reason: 'export:csv' });
	});

	it('allows spending the balance down to exactly zero', () => {
		expect(spend(250, 250, 'export:csv').delta).toBe(-250);
	});

	it('refuses to overspend', () => {
		expect(() => spend(100, 250, 'export:csv')).toThrow(InsufficientCreditsError);
	});

	it('refuses a zero, negative, or fractional spend', () => {
		// A fractional spend would make the balance non-integral and quietly un-auditable.
		expect(() => spend(1000, 0, 'x')).toThrow(RangeError);
		expect(() => spend(1000, -5, 'x')).toThrow(RangeError);
		expect(() => spend(1000, 1.5, 'x')).toThrow(RangeError);
	});

	it('refuses a non-positive grant', () => {
		expect(() => grant(0, 'x')).toThrow(RangeError);
	});
});
