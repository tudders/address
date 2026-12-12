import { isAgentId } from '../domain/agent';
import { AgentNotFoundError } from '../domain/errors';
import {
	hookRules,
	legacyHookId,
	type HookRefusal,
	type IssuedHook,
	type SignedDelivery
} from '../domain/hook';
import type { Arrived } from '../ports/agent-homes';
import type { AgentsDependencies } from './dependencies';

// A delivery to one of the agent's issued hooks, `POST /hooks/agents/<agentId>/<hookId>`, signed
// as Standard Webhooks v1 (stage 7, decision 1), or to the legacy URL `/hooks/agents/<agentId>`,
// signed the pre-stage-7 way. This side reads the headers, refuses what can never be stored, and
// pre-checks the five-minute window to save a home call. The home finds the hook, checks the window
// against its own clock (the check that counts) and the signature, and stores the item, in one call
// (decision 3). Nothing here ever sees a secret.

/** Why a delivery was turned away: the home's reasons, and its size. Each is a permanent 4xx. */
export type DeliveryRefusal = HookRefusal | 'too_large';

/** The HTTP status for each refusal (models.md, "Receiving a delivery"). */
export const hookRefusalStatus: Readonly<Record<DeliveryRefusal, number>> = {
	invalid_arrival: 400,
	too_large: 413,
	invalid_signature: 401,
	stale_signature: 401,
	hook_not_found: 404,
	hook_revoked: 410,
	conflict: 409
};

const refusals: Readonly<Record<DeliveryRefusal, string>> = {
	invalid_arrival:
		'Send a body and the webhook-id, webhook-timestamp, and webhook-signature headers (Standard Webhooks v1).',
	too_large: `A webhook payload is at most ${hookRules.payloadBytes / 1024} KiB. Push a reference, not the data.`,
	invalid_signature: "The webhook signature does not match this hook's secret.",
	stale_signature:
		'The webhook-timestamp is more than five minutes from now. Sign the delivery again and resend it.',
	hook_not_found: 'No webhook at this address.',
	hook_revoked: "This webhook was revoked. Ask the agent's admin for a new one.",
	conflict: 'That webhook-id was already used for a different body. Send a new webhook-id.'
};

export interface ReceiveHookInput {
	/** The agent the URL names, by id. */
	readonly agentId: string;
	/** The hook the URL names. Null: the legacy URL, `/hooks/agents/<agentId>`. */
	readonly hookId: string | null;
	/** The exact bytes received. The signature covers them, so they are never parsed here. */
	readonly payload: string;
	/** The request's headers, as received. */
	readonly headers: { get(name: string): string | null };
}

/** What a delivery made: the item (or the first one, for a redelivery), and whose hook it came by. */
export interface HookArrival {
	readonly arrived: Arrived;
	readonly hook: Pick<IssuedHook, 'id' | 'trust'>;
	/** Stored `refused`: the hook had started its turns for the day. */
	readonly capped: boolean;
}

export type ReceiveHookResult =
	{ ok: true; value: HookArrival } | { ok: false; reason: DeliveryRefusal; message: string };

function refused(reason: DeliveryRefusal): {
	ok: false;
	reason: DeliveryRefusal;
	message: string;
} {
	return { ok: false, reason, message: refusals[reason] };
}

/** Visible ASCII, no spaces: a `webhook-id` is the redelivery key and is never shown as text. */
const webhookIdPattern = new RegExp(`^[\\x21-\\x7e]{1,${hookRules.webhookIdMax}}$`);
const timestampPattern = /^\d{1,12}$/;
/** A hook id in a URL: short and plain. The home decides whether it names a hook. */
const hookIdPattern = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The delivery as signed, from the headers, or why it can never be stored. At an issued hook's URL
 * the three v1 headers are required. A delivery signed the legacy way is passed on as one, so the
 * home answers `invalid_signature` for the wrong scheme, as it does at the legacy URL for a v1
 * delivery (models.md, "The signature").
 */
export function signedDeliveryOf(
	payload: string,
	headers: ReceiveHookInput['headers']
): SignedDelivery | 'invalid_arrival' {
	const id = headers.get(hookRules.headers.id);
	const timestamp = headers.get(hookRules.headers.timestamp);
	const signature = headers.get(hookRules.headers.signature);
	const legacy = headers.get(hookRules.legacySignatureHeader)?.trim() || null;

	const anyV1 = id !== null || timestamp !== null || signature !== null;
	if (!anyV1 && legacy) return { scheme: 'legacy', signature: legacy, body: payload };
	if (!anyV1 || id === null || timestamp === null || signature === null) return 'invalid_arrival';

	const signatures = signature.split(' ').filter(Boolean);
	if (!webhookIdPattern.test(id) || !timestampPattern.test(timestamp) || !signatures.length) {
		return 'invalid_arrival';
	}
	// The scheme follows the headers, never the URL; the home matches it against the hook's.
	return { scheme: 'v1', id, timestamp: Number(timestamp), signatures, body: payload };
}

/** Whether a v1 timestamp is inside the window. Only a pre-check: the home's clock decides. */
export function insideWindow(timestampSeconds: number, now: Date): boolean {
	return Math.abs(now.getTime() - timestampSeconds * 1000) <= hookRules.toleranceSeconds * 1000;
}

/**
 * Verify, then store, in one home call. A redelivery under the same `webhook-id` and bytes answers
 * the first item (`duplicate: true`); the same id with other bytes is `conflict` and stores nothing.
 */
export async function receiveHook(
	deps: Pick<AgentsDependencies, 'homes' | 'now'>,
	input: ReceiveHookInput
): Promise<ReceiveHookResult> {
	// Cheap refusals first: nothing is called for a delivery that can never be stored.
	if (!isAgentId(input.agentId)) return refused('hook_not_found');
	// `legacy` is reachable only at the legacy URL, so its secret never signs for an issued hook's.
	if (
		input.hookId !== null &&
		(input.hookId === legacyHookId || !hookIdPattern.test(input.hookId))
	) {
		return refused('hook_not_found');
	}
	if (new TextEncoder().encode(input.payload).byteLength > hookRules.payloadBytes) {
		return refused('too_large');
	}
	if (!input.payload.trim()) return refused('invalid_arrival');

	const delivery = signedDeliveryOf(input.payload, input.headers);
	if (delivery === 'invalid_arrival') return refused('invalid_arrival');
	const at = deps.now();
	if (delivery.scheme === 'v1' && !insideWindow(delivery.timestamp, at)) {
		return refused('stale_signature');
	}

	try {
		const answer = await deps.homes.receiveHook(input.agentId, {
			hookId: input.hookId,
			delivery,
			at
		});
		if (!answer.ok) return refused(answer.reason);
		return {
			ok: true,
			value: { arrived: answer.arrived, hook: answer.hook, capped: answer.capped }
		};
	} catch (error) {
		// A home that was never born has no hooks: the same answer as an unknown one.
		if (error instanceof AgentNotFoundError) return refused('hook_not_found');
		throw error;
	}
}
