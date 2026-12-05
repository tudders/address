import { beforeEach, describe, expect, it } from 'vitest';

import { receiveWebhook } from './receive-webhook';
import { MalformedDeliveryError, WebhookVerificationError } from '../domain/errors';
import type { WebhookDelivery } from '../domain/delivery';
import type { WebhookRepository } from '../ports/webhook-repository';
import type { WebhookVerifier } from '../ports/webhook-verifier';
import type { WebhooksDependencies } from './dependencies';

// A fake repository and a fake verifier, not a mocked database and no real crypto. Because the
// application depends on ports, the whole receive path is testable in memory.

function createFakeRepository() {
	const deliveries: WebhookDelivery[] = [];

	const repository: WebhookRepository = {
		recordDelivery: async (delivery) => {
			const duplicate = deliveries.some(
				(row) => row.source === delivery.source && row.deliveryId === delivery.deliveryId
			);
			if (duplicate) return false;
			deliveries.push(delivery);
			return true;
		},
		listDeliveries: async (limit) => deliveries.slice(0, limit)
	};

	return { repository, deliveries };
}

// Accepts any signature equal to 'valid' and reads the delivery facts straight from the JSON body,
// standing in for the HMAC adapter.
const fakeVerifier: WebhookVerifier = {
	verify: async (payload, signature) => {
		if (signature !== 'valid') throw new WebhookVerificationError('signature does not match');
		const body = JSON.parse(payload) as { id: string; type: string };
		return { deliveryId: body.id, eventType: body.type, payload };
	}
};

let fake: ReturnType<typeof createFakeRepository>;
let deps: WebhooksDependencies;

beforeEach(() => {
	fake = createFakeRepository();
	deps = { repository: fake.repository, verifierFor: () => fakeVerifier };
});

const ping = {
	source: 'test',
	payload: JSON.stringify({ id: 'evt_1', type: 'test.ping' }),
	signature: 'valid'
} as const;

describe('receiving a webhook', () => {
	it('records a verified delivery', async () => {
		await expect(receiveWebhook(deps, ping)).resolves.toBe('recorded');

		expect(fake.deliveries).toHaveLength(1);
		expect(fake.deliveries[0]).toMatchObject({
			source: 'test',
			deliveryId: 'evt_1',
			eventType: 'test.ping'
		});
	});

	it('treats a redelivered id as a duplicate and records nothing new', async () => {
		await receiveWebhook(deps, ping);

		await expect(receiveWebhook(deps, ping)).resolves.toBe('duplicate');
		expect(fake.deliveries).toHaveLength(1);
	});

	it('records nothing when the signature does not verify', async () => {
		await expect(receiveWebhook(deps, { ...ping, signature: 'forged' })).rejects.toThrow(
			WebhookVerificationError
		);
		expect(fake.deliveries).toHaveLength(0);
	});

	it('records nothing when a verified body is not a well-formed delivery', async () => {
		const missingId = { ...ping, payload: JSON.stringify({ id: '', type: 'test.ping' }) };

		await expect(receiveWebhook(deps, missingId)).rejects.toThrow(MalformedDeliveryError);
		expect(fake.deliveries).toHaveLength(0);
	});
});
