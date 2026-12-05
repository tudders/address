// Credits are an append-only ledger, not a mutable balance column. Two concurrent spends that each
// read a balance, subtract, and write it back will lose one of the writes; two concurrent inserts
// cannot. The balance is always a fold over the entries.

import { InsufficientCreditsError } from './errors';

/** Positive delta = granted (a purchase). Negative delta = spent. */
export interface CreditEntry {
	readonly delta: number;
	readonly reason: string;
	readonly createdAt: Date;
}

export function creditBalance(entries: readonly CreditEntry[]): number {
	return entries.reduce((total, entry) => total + entry.delta, 0);
}

export function canSpend(balance: number, amount: number): boolean {
	return amount <= balance;
}

/**
 * Validates a spend against a balance and returns the ledger delta to append.
 * Throws rather than returning a falsy value: silently under-charging is worse than a 402.
 */
export function spend(balance: number, amount: number, reason: string): CreditEntry {
	if (!Number.isInteger(amount) || amount <= 0) {
		throw new RangeError(`Credit spend must be a positive integer; received ${amount}.`);
	}
	if (!canSpend(balance, amount)) {
		throw new InsufficientCreditsError(balance, amount);
	}
	return { delta: -amount, reason, createdAt: new Date() };
}

export function grant(amount: number, reason: string): CreditEntry {
	if (!Number.isInteger(amount) || amount <= 0) {
		throw new RangeError(`Credit grant must be a positive integer; received ${amount}.`);
	}
	return { delta: amount, reason, createdAt: new Date() };
}
