import { describe, expect, it } from 'vitest';

import { hookVerifier } from './hook-verifier';

async function sign(secret: string, payload: string): Promise<string> {
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
	return Buffer.from(signature).toString('hex');
}

describe("an agent's webhook signature", () => {
	const payload = '{"id":"evt_1","text":"hello"}';

	it('verifies with the webhooks module scheme under the agent secret', async () => {
		expect(
			await hookVerifier.verify('agent-secret', payload, await sign('agent-secret', payload))
		).toBe(true);
	});

	it('fails under another secret, for changed bytes, and for junk', async () => {
		const signature = await sign('agent-secret', payload);
		expect(await hookVerifier.verify('other-secret', payload, signature)).toBe(false);
		expect(await hookVerifier.verify('agent-secret', `${payload} `, signature)).toBe(false);
		expect(await hookVerifier.verify('agent-secret', payload, 'not-hex')).toBe(false);
	});
});
