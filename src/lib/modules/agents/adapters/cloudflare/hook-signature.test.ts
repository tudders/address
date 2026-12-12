import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { newHookSecret, signV1, signaturesOf, verifyDelivery } from './hook-signature';

// Verifying a delivery inside the home (agents stage 7): Standard Webhooks v1 against its published
// test vector, the five-minute window, several signatures, and the pre-stage-7 legacy scheme.

// The vector from the Standard Webhooks specification and its reference libraries.
const vector = {
	secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
	id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
	timestamp: 1614265330,
	body: '{"test": 2432232314}',
	signature: 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE='
};
const sent = new Date(vector.timestamp * 1000);
const v1 = (overrides: Partial<{ id: string; timestamp: number; body: string }> = {}) => ({
	scheme: 'v1' as const,
	id: overrides.id ?? vector.id,
	timestamp: overrides.timestamp ?? vector.timestamp,
	signatures: [vector.signature],
	body: overrides.body ?? vector.body
});

describe('a Standard Webhooks v1 delivery', () => {
	it('verifies the published test vector, and signs it the same way', async () => {
		expect(await verifyDelivery(vector.secret, v1(), sent)).toBe('ok');
		expect(await signV1(vector.secret, vector.id, vector.timestamp, vector.body)).toBe(
			vector.signature
		);
	});

	it('refuses a changed body, id, or timestamp, and another secret', async () => {
		expect(await verifyDelivery(vector.secret, v1({ body: '{"test": 1}' }), sent)).toBe(
			'invalid_signature'
		);
		expect(await verifyDelivery(vector.secret, v1({ id: 'msg_other' }), sent)).toBe(
			'invalid_signature'
		);
		expect(await verifyDelivery(vector.secret, v1({ timestamp: vector.timestamp + 1 }), sent)).toBe(
			'invalid_signature'
		);
		expect(await verifyDelivery(newHookSecret(), v1(), sent)).toBe('invalid_signature');
	});

	it('refuses a timestamp more than five minutes either side of the home clock as stale', async () => {
		const at = (seconds: number) => new Date((vector.timestamp + seconds) * 1000);
		expect(await verifyDelivery(vector.secret, v1(), at(300))).toBe('ok');
		expect(await verifyDelivery(vector.secret, v1(), at(-300))).toBe('ok');
		expect(await verifyDelivery(vector.secret, v1(), at(360))).toBe('stale_signature');
		expect(await verifyDelivery(vector.secret, v1(), at(-360))).toBe('stale_signature');
	});

	it('accepts a header with several signatures when one of them matches', async () => {
		const signatures = signaturesOf(
			`v1,${btoa('not the signature at all, 32 b')} v2,ignored ${vector.signature}`
		);
		expect(signatures).toHaveLength(2);
		expect(await verifyDelivery(vector.secret, { ...v1(), signatures }, sent)).toBe('ok');
		expect(
			await verifyDelivery(vector.secret, { ...v1(), signatures: ['v1,not base64!'] }, sent)
		).toBe('invalid_signature');
		expect(await verifyDelivery(vector.secret, { ...v1(), signatures: [] }, sent)).toBe(
			'invalid_signature'
		);
	});

	it('makes secrets of 32 random bytes after whsec_, each its own', () => {
		const secret = newHookSecret();
		expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
		expect(atob(secret.slice(6))).toHaveLength(32);
		expect(newHookSecret()).not.toBe(secret);
	});

	it('never verifies a v1 delivery against a secret that is not a v1 secret', async () => {
		expect(await verifyDelivery('a'.repeat(64), v1(), sent)).toBe('invalid_signature');
	});
});

describe('a legacy delivery', () => {
	const secret = 'ab'.repeat(32);
	const body = JSON.stringify({ id: 'evt_1', text: 'Hello' });
	const hex = createHmac('sha256', secret).update(body).digest('hex');

	it('verifies the hex HMAC of the body, keyed by the secret as text, at any time', async () => {
		const delivery = { scheme: 'legacy' as const, signature: hex, body };
		expect(await verifyDelivery(secret, delivery, new Date(0))).toBe('ok');
		expect(await verifyDelivery(secret, delivery, new Date('2030-01-01'))).toBe('ok');
	});

	it('refuses another body, another secret, and a signature that is not hex', async () => {
		expect(
			await verifyDelivery(secret, { scheme: 'legacy', signature: hex, body: `${body} ` }, sent)
		).toBe('invalid_signature');
		expect(await verifyDelivery('other', { scheme: 'legacy', signature: hex, body }, sent)).toBe(
			'invalid_signature'
		);
		expect(await verifyDelivery(secret, { scheme: 'legacy', signature: 'zz', body }, sent)).toBe(
			'invalid_signature'
		);
	});
});
