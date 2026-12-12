import { hookRules, newHookSecret, type SignedDelivery } from '../../domain/hook';

// Checking a webhook's signature inside the agent's home (agents stage 7), so the secret never leaves
// it. `worker.js` imports `AgentHome` directly and cannot resolve `$lib`, so this is Web Crypto with
// relative imports only, not the `webhooks` module.
//
// - `v1` is Standard Webhooks (https://www.standardwebhooks.com/): HMAC-SHA256 keyed by the bytes of
//   the secret after `whsec_`, over `${webhook-id}.${webhook-timestamp}.${body}`, sent as one or more
//   space-separated `v1,<base64>`, with a timestamp within five minutes of the home's clock.
// - `legacy` is the pre-stage-7 scheme: hex HMAC-SHA256 of the body, keyed by the secret's text.
//
// Every comparison is `crypto.subtle.verify`, which compares in constant time.

export { newHookSecret, type SignedDelivery };

const encoder = new TextEncoder();

function base64Bytes(text: string): Uint8Array | null {
	if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
	try {
		const binary = atob(text);
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		return bytes;
	} catch {
		return null;
	}
}

function hexBytes(hex: string): Uint8Array | null {
	if (hex.length === 0 || hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) return null;
	const bytes = new Uint8Array(hex.length / 2);
	for (let i = 0; i < bytes.length; i++)
		bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	return bytes;
}

function hmacKey(raw: Uint8Array): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		'raw',
		raw as BufferSource,
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign', 'verify']
	);
}

/** The key a `v1` secret names: the bytes after `whsec_`. Null for a secret that is not one. */
function v1Key(secret: string): Uint8Array | null {
	return secret.startsWith('whsec_') ? base64Bytes(secret.slice('whsec_'.length)) : null;
}

/** Whether `timestamp` (Unix seconds) is within the window of `now`. */
export function inWindow(timestamp: number, now: Date): boolean {
	return (
		Number.isFinite(timestamp) &&
		Math.abs(now.getTime() / 1000 - timestamp) <= hookRules.toleranceSeconds
	);
}

/**
 * 'ok', or why not. v1: the timestamp is within five minutes of `now`, and any `v1,<base64>` in the
 * list is HMAC-SHA256(key, `${id}.${timestamp}.${body}`). legacy: the hex HMAC of the body.
 */
export async function verifyDelivery(
	secret: string,
	delivery: SignedDelivery,
	now: Date
): Promise<'ok' | 'stale_signature' | 'invalid_signature'> {
	if (delivery.scheme === 'legacy') {
		const signature = hexBytes(delivery.signature.trim());
		if (!signature) return 'invalid_signature';
		const key = await hmacKey(encoder.encode(secret));
		const valid = await crypto.subtle.verify(
			'HMAC',
			key,
			signature as BufferSource,
			encoder.encode(delivery.body)
		);
		return valid ? 'ok' : 'invalid_signature';
	}

	const raw = v1Key(secret);
	if (!raw) return 'invalid_signature';
	if (!inWindow(delivery.timestamp, now)) return 'stale_signature';
	const key = await hmacKey(raw);
	const signed = encoder.encode(`${delivery.id}.${delivery.timestamp}.${delivery.body}`);
	for (const entry of delivery.signatures) {
		const [version, value] = entry.split(',', 2);
		if (version !== 'v1' || !value) continue;
		const bytes = base64Bytes(value);
		if (bytes && (await crypto.subtle.verify('HMAC', key, bytes as BufferSource, signed))) {
			return 'ok';
		}
	}
	return 'invalid_signature';
}

/** Signs a `v1` delivery the way a sender does: `v1,<base64>`. For tests, and a sender's script. */
export async function signV1(
	secret: string,
	id: string,
	timestamp: number,
	body: string
): Promise<string> {
	const raw = v1Key(secret);
	if (!raw) throw new Error('A v1 secret starts with whsec_.');
	const mac = await crypto.subtle.sign(
		'HMAC',
		await hmacKey(raw),
		encoder.encode(`${id}.${timestamp}.${body}`)
	);
	return `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
}

/**
 * Parses the `webhook-signature` header: space-separated `v1,<base64>` entries. Anything else in it
 * is ignored, as Standard Webhooks says.
 */
export function signaturesOf(header: string): string[] {
	return header.split(' ').filter((entry) => entry.startsWith('v1,'));
}
