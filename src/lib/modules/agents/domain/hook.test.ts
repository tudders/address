import { describe, expect, it } from 'vitest';

import { InvalidArrivalError } from './errors';
import { readHookDelivery } from './hook';

describe('reading a verified webhook payload', () => {
	it('takes id, source, subject, and text, and keeps every other field', () => {
		expect(
			readHookDelivery(
				JSON.stringify({
					id: 'evt_1',
					type: 'instruction',
					source: 'Zapier',
					subject: 'Welcome',
					text: 'Post a welcome message in place:allotment-swap',
					priority: 2
				})
			)
		).toEqual({
			author: 'hook:zapier',
			externalId: 'evt_1',
			subject: 'Welcome',
			body: 'Post a welcome message in place:allotment-swap',
			meta: { type: 'instruction', priority: 2 }
		});
	});

	it('stores the whole payload as the body when there is no text', () => {
		const payload = JSON.stringify({ type: 'ping', value: 42 });
		expect(readHookDelivery(payload)).toEqual({
			author: 'hook:default',
			externalId: null,
			subject: null,
			body: payload,
			meta: { type: 'ping' }
		});
	});

	it('takes a body that is not JSON as text', () => {
		expect(readHookDelivery('plain words')).toMatchObject({
			author: 'hook:default',
			body: 'plain words'
		});
	});

	it('refuses an empty or oversized payload, and an overlong id', () => {
		expect(() => readHookDelivery('  ')).toThrow(InvalidArrivalError);
		expect(() => readHookDelivery('x'.repeat(64 * 1024 + 1))).toThrow(/at most 64 KiB/);
		expect(() => readHookDelivery(JSON.stringify({ id: 'x'.repeat(129) }))).toThrow(
			InvalidArrivalError
		);
	});
});
