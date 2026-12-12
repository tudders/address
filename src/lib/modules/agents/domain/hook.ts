import type { AgentId } from './agent';
import { InvalidArrivalError, InvalidHookRequestError } from './errors';
import { randomToken, systemRandom, type RandomBytes } from './ids';
import { hookKey, inboxRules } from './item';

// An agent's webhooks are issued like its mail addresses (agents stage 7): several per agent, each
// given to one outside system, each with its own secret, trust, and scope, and each revoked on its
// own. A hook is `content` unless an admin opted it into `instruction`, and then only for the tools
// and places its scope names, and only so many turns a day. The signature proves who sent the bytes;
// it says nothing about whether they are well formed, which is `readHookDelivery`'s job, after
// verification and never before.

export const hookRules = {
	/** Webhooks are notifications, not file transfers (the same cap as the webhooks module). */
	payloadBytes: 64 * 1024,
	webhookIdMax: 128,
	subjectMax: 300,
	toleranceSeconds: 5 * 60,
	dailyTurns: { default: 20, min: 1, max: 100 },
	placesMax: 10,
	givenToMax: 200,
	labelMax: 120,
	/** 16 base32 characters: 80 random bits, unique at any scale without a check. */
	idChars: 16,
	/** Standard Webhooks v1. */
	headers: { id: 'webhook-id', timestamp: 'webhook-timestamp', signature: 'webhook-signature' },
	/** The pre-stage-7 scheme, legacy hook only. */
	legacySignatureHeader: 'x-webhook-signature'
} as const;

/** The id of the hook migration 9 made from the secret every agent could have before stage 7. */
export const legacyHookId = 'legacy';

export type HookTrust = 'content' | 'instruction';
export const hookTools = ['create_forum', 'post'] as const;
export type HookTool = (typeof hookTools)[number];

export interface HookScope {
	/** Non-empty. */
	readonly tools: readonly HookTool[];
	/** Place ids (`place:<id>`), resolved at issue. Required, 1–10, when `tools` has `post`. */
	readonly places: readonly string[];
}

export interface IssuedHook {
	/** 16 base32 characters (80 random bits), or 'legacy'. */
	readonly id: string;
	readonly givenTo: string;
	readonly label: string | null;
	readonly trust: HookTrust;
	/** Null for content. */
	readonly scope: HookScope | null;
	/** Null for content. */
	readonly dailyTurns: number | null;
	readonly scheme: 'v1' | 'legacy';
	readonly issuedAt: Date;
	readonly revokedAt: Date | null;
}

/** What issuing needs, checked. Places arrive as labels or ids and are resolved by the caller. */
export interface HookIssueRequest {
	readonly givenTo: string;
	readonly label: string | null;
	readonly trust: HookTrust;
	/** [] for content. */
	readonly tools: readonly HookTool[];
	/** Labels or place ids, as typed. [] for content. */
	readonly places: readonly string[];
	/** Null for content. */
	readonly dailyTurns: number | null;
}

/**
 * A delivery as it reached the hook's URL, before anything is believed. `v1` is Standard Webhooks
 * (`webhook-id`, `webhook-timestamp`, `webhook-signature`); `legacy` is the pre-stage-7 hex HMAC of
 * the body. `body` is the exact text received: the signature covers it, so it is never parsed first.
 */
export type SignedDelivery =
	| {
			readonly scheme: 'v1';
			readonly id: string;
			readonly timestamp: number;
			readonly signatures: readonly string[];
			readonly body: string;
	  }
	| { readonly scheme: 'legacy'; readonly signature: string; readonly body: string };

/** Why a delivery was not stored. Every one is permanent for the sender. */
export type HookRefusal =
	| 'hook_not_found'
	| 'hook_revoked'
	| 'stale_signature'
	| 'invalid_signature'
	| 'conflict'
	| 'invalid_arrival';

/** A fresh hook id: 16 base32 characters. */
export function newHookId(random: RandomBytes = systemRandom): string {
	return randomToken(hookRules.idChars, random);
}

/** A new secret: `whsec_` and the base64 of 32 random bytes (Standard Webhooks). */
export function newHookSecret(random: RandomBytes = systemRandom): string {
	return `whsec_${btoa(String.fromCharCode(...random(32)))}`;
}

/** The canonical key of one issued hook, the target of its `grant` and `revoke` receipts. */
export function hookTarget(agentId: AgentId, hookId: string): string {
	return `agent:${agentId}/hook/${hookId}`;
}

/** Who a delivery to an issued hook is from: the hook, whatever the payload claims. */
export function hookAuthor(hook: Pick<IssuedHook, 'id'>): string {
	return `hook:${hook.id}`;
}

/** The reason a delivery over its hook's daily cap is stored `refused` with. */
export function hookCapReason(dailyTurns: number): string {
	return `This webhook has started its ${dailyTurns} turns for today.`;
}

function trimmed(value: unknown): string | null {
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function list(value: unknown): string[] {
	if (value === undefined || value === null || value === '') return [];
	const items = Array.isArray(value) ? value : String(value).split(',');
	return [...new Set(items.map((item) => String(item).trim()).filter(Boolean))];
}

/**
 * Checks a request to issue a hook. `givenTo` is required. `trust` defaults to `content`, which takes
 * no tools, places, or cap. An `instruction` hook needs at least one tool, and one to ten places when
 * it may `post`; its cap defaults to 20 and is between 1 and 100. Throws `InvalidHookRequestError`.
 */
export function parseHookIssue(input: Record<string, unknown>): HookIssueRequest {
	const fail = (message: string) => new InvalidHookRequestError(message);
	const givenTo = trimmed(input.givenTo);
	if (!givenTo) throw fail('Say who or what the webhook is for, in givenTo.');
	if (givenTo.length > hookRules.givenToMax)
		throw fail(`givenTo is at most ${hookRules.givenToMax} characters.`);
	const label = trimmed(input.label);
	if (label && label.length > hookRules.labelMax)
		throw fail(`A label is at most ${hookRules.labelMax} characters.`);

	const trust = input.trust ?? 'content';
	if (trust !== 'content' && trust !== 'instruction')
		throw fail('trust is "content" or "instruction".');
	const tools = list(input.tools);
	const places = list(input.places);
	const capGiven = input.dailyTurns !== undefined && input.dailyTurns !== null;

	if (trust === 'content') {
		if (tools.length > 0 || places.length > 0 || capGiven) {
			throw fail('A content webhook never instructs, so it takes no tools, places, or cap.');
		}
		return { givenTo, label, trust, tools: [], places: [], dailyTurns: null };
	}

	if (tools.length === 0) throw fail('An instruction webhook needs the tools it may ask for.');
	const unknown = tools.find((tool) => !(hookTools as readonly string[]).includes(tool));
	if (unknown) throw fail(`A webhook may ask for ${hookTools.join(' or ')}, not ${unknown}.`);
	if (tools.includes('post') && places.length === 0)
		throw fail('A webhook that may post needs the places it may post in.');
	if (places.length > hookRules.placesMax)
		throw fail(`A webhook may post in at most ${hookRules.placesMax} places.`);

	const { min, max } = hookRules.dailyTurns;
	const dailyTurns = capGiven ? Number(input.dailyTurns) : hookRules.dailyTurns.default;
	if (!Number.isInteger(dailyTurns) || dailyTurns < min || dailyTurns > max)
		throw fail(`dailyTurns is a whole number from ${min} to ${max}.`);

	return { givenTo, label, trust, tools: tools as HookTool[], places, dailyTurns };
}

/** What a verified delivery says, in the inbox's terms. */
export interface HookDelivery {
	/**
	 * `hook:<source>`: the legacy hook's author rule, who the sender says it is. An issued hook's
	 * deliveries are authored by the hook itself (`hookAuthor`), and the source is only `meta`.
	 */
	readonly author: string;
	/** The payload's own `id`: the legacy redelivery key. An issued hook uses `webhook-id`. */
	readonly externalId: string | null;
	readonly subject: string | null;
	readonly body: string;
	readonly meta: Readonly<Record<string, unknown>>;
}

/**
 * Reads a verified payload. JSON with any of `id` (the sender's delivery id), `type`, `source`,
 * `subject`, and `text` reads as those; the whole payload is the body unless `text` is given, and
 * every other field is kept in `meta`, with `source` when there is one. A body that isn't JSON is
 * stored as text from `hook:default`.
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
	const id = trimmed(record.id);
	if (id && id.length > hookRules.webhookIdMax) {
		throw new InvalidArrivalError(`A delivery id is at most ${hookRules.webhookIdMax} characters.`);
	}
	const text = trimmed(record.text);
	const source = trimmed(record.source);
	const subject = trimmed(record.subject)?.slice(0, hookRules.subjectMax) ?? null;
	const rest = Object.fromEntries(
		Object.entries(record).filter(([key]) => !['id', 'source', 'subject', 'text'].includes(key))
	);
	return {
		author: hookKey(source),
		externalId: id,
		subject,
		body: (text ?? payload).slice(0, inboxRules.bodyMax),
		meta: { ...(text ? rest : { type: record.type ?? null }), ...(source ? { source } : {}) }
	};
}
