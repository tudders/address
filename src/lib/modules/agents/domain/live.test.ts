import { describe, expect, it } from 'vitest';

import { InvalidCursorError, statusOf } from './errors';
import { closingFrame, leaseUntil, liveCloseCodes, liveClosings, liveRules } from './live';

describe('live rules', () => {
	it('are the limits the stage agreed', () => {
		expect(liveRules).toMatchObject({
			leaseMs: 900_000,
			socketsPerHome: 100,
			socketsPerViewer: 5,
			catchUpMax: 50,
			streamFlushMs: 250,
			streamCallsPerTurn: 16,
			tokenTextMax: 2048,
			historyDefault: 50,
			historyMax: 100
		});
	});

	it('gives every close reason its code and words', () => {
		expect(
			Object.fromEntries(Object.entries(liveClosings).map(([reason, { code }]) => [reason, code]))
		).toEqual({
			lease_ended: 4001,
			replaced: 4002,
			invalid_cursor: 4400,
			receive_only: 4400,
			unauthenticated: 4401,
			not_a_member: 4403,
			not_found: 4404,
			too_many: 4429
		});
		expect(new Set(Object.values(liveClosings).map(({ code }) => code))).toEqual(
			new Set(Object.values(liveCloseCodes))
		);
		expect(closingFrame('not_a_member')).toEqual({
			type: 'closing',
			error: {
				code: 'not_a_member',
				message: 'You are no longer a member of this organisation.'
			}
		});
	});

	it('says a bad cursor in the same words on the socket as over HTTP', () => {
		expect(closingFrame('invalid_cursor').error.message).toBe(new InvalidCursorError().message);
	});
});

describe('a lease', () => {
	const now = Date.UTC(2026, 11, 13, 10);

	it('lasts 15 minutes', () => {
		expect(leaseUntil(now, null)).toBe(now + 15 * 60_000);
		expect(leaseUntil(now, now + 24 * 3_600_000)).toBe(now + 15 * 60_000);
	});

	it('ends with the session when that is sooner', () => {
		expect(leaseUntil(now, now + 60_000)).toBe(now + 60_000);
	});
});

describe('an invalid cursor', () => {
	it('is a 400 with its own code', () => {
		const error = new InvalidCursorError();
		expect(error.code).toBe('invalid_cursor');
		expect(error.message).toBe(
			'That cursor did not come from this conversation. Start again from the latest messages.'
		);
		expect(statusOf(error)).toBe(400);
	});
});
