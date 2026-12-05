import { WebhookVerificationError } from '../../domain/errors';
import type { VerifiedWebhook } from '../../domain/delivery';
import type { WebhookVerifier } from '../../ports/webhook-verifier';

// The signing scheme of the test source: hex-encoded HMAC-SHA256 over the raw request body with a
// shared secret. Web Crypto is a runtime primitive, not a vendor SDK, but a wire protocol's
// signature scheme is still adapter territory -- the domain must not know how a sender signs.

const encoder = new TextEncoder();

function hexToBytes(hex: string): Uint8Array | null {
	if (hex.length === 0 || hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) return null;
	const bytes = new Uint8Array(hex.length / 2);
	for (let i = 0; i < bytes.length; i++) {
		bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	}
	return bytes;
}

/**
 * The mapper half of the adapter: after the signature verified, the wire JSON's `id` and `type`
 * become the delivery facts. Parsing happens here and only here -- after verification, never
 * before -- and whether the facts make a recordable delivery is the domain's decision, not ours.
 */
function toVerifiedWebhook(payload: string): VerifiedWebhook {
	let body: unknown;
	try {
		body = JSON.parse(payload);
	} catch {
		return { deliveryId: '', eventType: '', payload };
	}

	const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
	return {
		deliveryId: typeof record.id === 'string' ? record.id : '',
		eventType: typeof record.type === 'string' ? record.type : '',
		payload
	};
}

export function createHmacWebhookVerifier(secret: string): WebhookVerifier {
	const key = crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['verify']
	);

	return {
		async verify(payload, signature) {
			const signatureBytes = hexToBytes(signature);
			if (!signatureBytes) throw new WebhookVerificationError('signature is not valid hex');

			// crypto.subtle.verify compares in constant time; never compare hex strings with ===, that
			// leaks how many leading characters matched.
			const valid = await crypto.subtle.verify(
				'HMAC',
				await key,
				signatureBytes as BufferSource,
				encoder.encode(payload)
			);
			if (!valid) throw new WebhookVerificationError('signature does not match payload');

			return toVerifiedWebhook(payload);
		}
	};
}
