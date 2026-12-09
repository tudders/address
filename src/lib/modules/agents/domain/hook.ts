import { InvalidArrivalError } from './errors';
import { hookKey, inboxRules } from './item';

// An agent's own webhook: `POST /hooks/agents/<handle>`, signed with a secret only the agent's home
// and its owner hold. The signature proves who sent the bytes; it says nothing about whether they
// are well formed, which is this file's job, after verification and never before.

export const hookRules = {
	/** Webhooks are notifications, not file transfers (the same cap as the webhooks module). */
	payloadBytes: 64 * 1024,
	externalIdMax: 128,
	subjectMax: 300,
	/** The header the signature travels in: hex HMAC-SHA256 of the raw body. */
	signatureHeader: 'x-webhook-signature'
} as const;

/** What a verified delivery says, in the inbox's terms. */
export interface HookDelivery {
	/** `hook:<source>`: who the sender says it is. Holding the secret is what makes it believable. */
	readonly author: string;
	readonly externalId: string | null;
	readonly subject: string | null;
	readonly body: string;
	readonly meta: Readonly<Record<string, unknown>>;
}

function stringField(record: Record<string, unknown>, name: string): string | null {
	const value = record[name];
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Reads a verified payload. JSON with any of `id` (the sender's delivery id: a redelivery with the
 * same id is the same item), `type`, `source`, `subject`, and `text` reads as those; the whole
 * payload is the body unless `text` is given, and every other field is kept in `meta`. A body that
 * isn't JSON is stored as text from `hook:default`.
 */
export function readHookDelivery(payload: string): HookDelivery {
	if (new TextEncoder().encode(payload).length > hookRules.payloadBytes) {
		throw new InvalidArrivalError(
			`A webhook payload is at most ${hookRules.payloadBytes / 1024} KiB. Push a reference, not the data.`,
			true
		);
	}
	if (!payload.trim()) throw new InvalidArrivalError('A webhook payload needs some content.');

	let parsed: unknown;
	try {
		parsed = JSON.parse(payload);
	} catch {
		return { author: hookKey(null), externalId: null, subject: null, body: payload, meta: {} };
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		return { author: hookKey(null), externalId: null, subject: null, body: payload, meta: {} };
	}

	const record = parsed as Record<string, unknown>;
	const id = stringField(record, 'id');
	if (id && id.length > hookRules.externalIdMax) {
		throw new InvalidArrivalError(
			`A delivery id is at most ${hookRules.externalIdMax} characters.`
		);
	}
	const text = stringField(record, 'text');
	const subject = stringField(record, 'subject')?.slice(0, hookRules.subjectMax) ?? null;
	const rest = Object.fromEntries(
		Object.entries(record).filter(([key]) => !['id', 'source', 'subject', 'text'].includes(key))
	);
	return {
		author: hookKey(stringField(record, 'source')),
		externalId: id,
		subject,
		body: (text ?? payload).slice(0, inboxRules.bodyMax),
		meta: text ? rest : { type: record.type ?? null }
	};
}
