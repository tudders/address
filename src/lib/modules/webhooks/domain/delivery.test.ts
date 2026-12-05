import { describe, expect, it } from 'vitest';

import { acceptDelivery, deliveryLimits, type VerifiedWebhook } from './delivery';
import { MalformedDeliveryError } from './errors';

const receivedAt = new Date('2026-07-12T00:00:00Z');

function verified(overrides: Partial<VerifiedWebhook> = {}): VerifiedWebhook {
	return { deliveryId: 'evt_1', eventType: 'test.ping', payload: '{"id":"evt_1"}', ...overrides };
}

describe('accepting a delivery', () => {
	it('stamps the source and the time of receipt onto the wire facts', () => {
		const delivery = acceptDelivery('test', verified(), receivedAt);

		expect(delivery).toMatchObject({ source: 'test', deliveryId: 'evt_1', receivedAt });
	});

	it('refuses a delivery without an id, because redelivery would be undetectable', () => {
		expect(() => acceptDelivery('test', verified({ deliveryId: '' }), receivedAt)).toThrow(
			MalformedDeliveryError
		);
	});

	it('refuses a delivery without an event type', () => {
		expect(() => acceptDelivery('test', verified({ eventType: '' }), receivedAt)).toThrow(
			MalformedDeliveryError
		);
	});

	it('refuses a payload past the size limit', () => {
		const oversized = verified({ payload: 'x'.repeat(deliveryLimits.payloadBytes + 1) });

		expect(() => acceptDelivery('test', oversized, receivedAt)).toThrow(MalformedDeliveryError);
	});
});
