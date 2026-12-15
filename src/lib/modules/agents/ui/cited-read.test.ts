import { describe, expect, it } from 'vitest';

import { citedRead } from './cited-read';

// What an action cites (recall R2, decision 7), as the approvals list shows it: the thread its turn
// read, linked, and which version and when. The address is the platform's; no member's words.

const place = '0f8e2b7a-1c3d-4e5f-8a9b-0c1d2e3f4a5b';

describe('citedRead', () => {
	it('links a thread read to its page, with its version and when it was read', () => {
		expect(
			citedRead({
				id: 7,
				address: `place:${place}/thread/t_42`,
				version: 3,
				readAt: '2026-12-15T10:03:00.000Z'
			})
		).toEqual({
			placeId: place,
			threadId: 't_42',
			version: 3,
			readAt: new Date('2026-12-15T10:03:00.000Z')
		});
	});

	it('links nothing for an address that is not a thread of a place', () => {
		for (const address of [`place:${place}`, 'place:general/thread/t1', `place:${place}/thread/`]) {
			expect(
				citedRead({ id: 1, address, version: 1, readAt: '2026-12-15T10:03:00.000Z' })
			).toMatchObject({ placeId: null, threadId: null });
		}
	});
});
