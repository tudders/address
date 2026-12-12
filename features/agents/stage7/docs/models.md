# Agents — stage 7 model diff

Global model: [`docs/project/model.md`](../../../../docs/project/model.md). Agent's **hook secret
(0..1)** becomes **issued hooks (0..\*)**, each given to someone, with its own trust and scope. An
**item** that arrived by mail or webhook can be a **turn root**, as an owner's chat message is. An
action's **initiator** can be a member, a member's address, or a hook. Everything is built on stage
9's schema (home migration 8, ledger migration 5).

## Entities

| Entity         | Owner       | Store                                           | Lifecycle in this stage                                                                                                           | Access                                                                             |
| -------------- | ----------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Hook           | `agents`    | Home SQLite `hook` (migration 9)                | Issued by an admin with a `grant` receipt; revoked once with a `revoke` receipt; never edited. The legacy secret is copied once.  | Members list (no secret); admins issue and revoke; the secret leaves the home once |
| Turn root      | `agents`    | Home `item` (`status` set)                      | A member's chat message, or an `instruction` arrival stored `delivered`; then `thinking`, then `answered`, `refused`, or `failed` | As the item                                                                        |
| Delivery path  | `agents`    | Home `edge` (`via`, from the item)              | One per issued address a message arrived through, written once (`INSERT OR IGNORE`)                                               | As the item                                                                        |
| Initiator      | `agents`    | Home `action.initiator`                         | The root's author when the action is proposed: `user:<id>`, `person:<email>`, or `hook:<hookId>`. Never changed                   | As the action                                                                      |
| Reply's source | `agents`    | Home `item.meta.answering` on the agent's reply | Written with the reply, in its insert; never changed                                                                              | As the message                                                                     |
| Meter channel  | composition | Analytics Engine `address_meters`, blob 2       | `chat`, `email`, or `webhook` on every `interaction` and `security` point                                                         | Sam, through the SQL API                                                           |

Coordination: unchanged. The home is single-threaded. `receiveHook`, `admit`, `arrive`, `propose`,
and `complete` each make their decision and their writes inside one `transactionSync`. The two async
steps (the signature's HMAC and the item id's hash) run before the transaction, and the transaction
re-reads what it depends on (the hook's `revoked_at`, the address, and the item by id).

## Receipts

| When                    | Home receipt                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Hook issued             | `grant agent:<id>/hook/<hookId>`, actor `user:<admin>`, content hash `sha256:<hex of the secret>`, result `ok`     |
| Hook revoked            | `revoke agent:<id>/hook/<hookId>`, actor `user:<admin>`, result `ok`; none for a second revoke                     |
| Legacy hook (migration) | none new: the hook row cites the last `update agent:<id>/hook` rotation receipt                                    |
| Delivery to a hook      | `post agent:<id>/inbox/<itemId>`, actor `hook:<hookId>` (legacy: `hook:<source>`), as stage 3                      |
| Owner mail              | `post agent:<id>/inbox/<itemId>`, actor `person:<email>`, as stage 3                                               |
| Second path             | none: an edge, not an event the trail needs                                                                        |
| Action, approval, reply | as stage 6. The cause is the mail's or delivery's `post` receipt, so the chain is arrival → action → place receipt |

The journey's trail (NEXT.md) reads:

```text
post     agent:<id>/inbox/<m>     actor person:sam@…        via agent:<id>/address/<owner>  depth 0
create   place:<p>                actor agent:<id>          cause ↑  action A1              depth 1
post     agent:<id>/message/<r1>  actor agent:<id>          cause ↑                         depth 2
post     agent:<id>/inbox/<h>     actor hook:<hookId>                                       depth 0
post     place:<p>/post/<q>       actor agent:<id>          cause ↑  action A2              depth 1
post     agent:<id>/message/<r2>  actor agent:<id>          cause ↑                         depth 2
```

## Home migration 9

`hook` is a child table (it references `receipt`, and nothing references it), so it can be rebuilt
later (stage 9's rule). Pure SQL; no code step.

```sql
CREATE TABLE hook (
	id TEXT PRIMARY KEY,
	given_to TEXT NOT NULL,
	label TEXT,
	trust TEXT NOT NULL CHECK (trust IN ('content', 'instruction')),
	scope TEXT,                    -- JSON HookScope; NULL for content
	daily_turns INTEGER,           -- NULL for content
	scheme TEXT NOT NULL CHECK (scheme IN ('v1', 'legacy')),
	secret TEXT NOT NULL,
	issued_at INTEGER NOT NULL,
	revoked_at INTEGER,
	receipt_id TEXT NOT NULL REFERENCES receipt (id)
);
CREATE INDEX hook_issued_at_id_idx ON hook (issued_at, id);

-- The secret every agent could have before stage 7 becomes hook 'legacy': content trust, the old
-- scheme, reachable only at /hooks/agents/<agentId>. Its receipt is its last rotation. A secret with
-- no rotation receipt cannot exist (rotation is the only writer), and the JOIN skips one if it did.
INSERT INTO hook (id, given_to, label, trust, scope, daily_turns, scheme, secret, issued_at,
	revoked_at, receipt_id)
SELECT 'legacy', 'legacy', 'Webhook from before stage 7', 'content', NULL, NULL, 'legacy',
	s.value, s.created_at, NULL, r.id
FROM secret s
JOIN receipt r ON r.id = (
	SELECT id FROM receipt
	WHERE verb = 'update' AND target = (SELECT 'agent:' || agent_id || '/hook' FROM profile)
	ORDER BY occurred_at DESC, id DESC LIMIT 1)
WHERE s.name = 'hook';
```

Nothing else changes shape:

- **`item`.** `status` and `reason` already exist. Since stage 7 they are set on an arrival that
  starts a turn, or is refused one (the hook cap). `seq` stays NULL for arrivals, so the partial
  `item_chat_seq_idx` is not written. No index is added: the arrival pass reads by primary key.
- **`secret`.** The `hook` row stays, unread, so stage 9 code rolled back still verifies the legacy
  scheme. Revoking hook `legacy` deletes it.
- **`edge`.** No change. A second path is another `(item:<id>, 'via', agent:<id>/address/<addressId>)`
  row.

## Shapes

### Hook

```ts
// agents/domain/hook.ts
export const hookRules = {
	payloadBytes: 64 * 1024,
	webhookIdMax: 128,
	subjectMax: 300,
	toleranceSeconds: 5 * 60,
	dailyTurns: { default: 20, min: 1, max: 100 },
	placesMax: 10,
	givenToMax: 200,
	labelMax: 120,
	/** Standard Webhooks v1. */
	headers: { id: 'webhook-id', timestamp: 'webhook-timestamp', signature: 'webhook-signature' },
	/** The pre-stage-7 scheme, legacy hook only. */
	legacySignatureHeader: 'x-webhook-signature'
} as const;

export type HookTrust = 'content' | 'instruction';

export interface HookScope {
	/** Non-empty. */
	readonly tools: readonly ('create_forum' | 'post')[];
	/** Place ids (`place:<id>`), resolved at issue. Required, 1–10, when `tools` has `post`. */
	readonly places: readonly string[];
}

export interface IssuedHook {
	/** 16 base32 characters (80 random bits), or 'legacy'. */
	readonly id: string;
	readonly givenTo: string;
	readonly label: string | null;
	readonly trust: HookTrust;
	readonly scope: HookScope | null; // null for content
	readonly dailyTurns: number | null; // null for content
	readonly scheme: 'v1' | 'legacy';
	readonly issuedAt: Date;
	readonly revokedAt: Date | null;
}

/** What issuing needs, checked. Places arrive as labels or ids and are resolved by the caller. */
export interface HookIssueRequest {
	readonly givenTo: string;
	readonly label: string | null;
	readonly trust: HookTrust;
	readonly tools: readonly ('create_forum' | 'post')[]; // [] for content
	readonly places: readonly string[]; // labels or place ids, as typed
	readonly dailyTurns: number | null;
}

export function parseHookIssue(input: Record<string, unknown>): HookIssueRequest; // throws InvalidHookRequestError
export function hookTarget(agentId: AgentId, hookId: string): string; // `agent:<id>/hook/<hookId>`
export function hookAuthor(hook: Pick<IssuedHook, 'id'>): string; // `hook:<hookId>`
```

`parseHookIssue` rules: `givenTo` is required (as an address's). `trust` defaults to `content`. A
`content` hook takes no tools, places, or cap. An `instruction` hook needs at least one tool, and
one to ten places when it has `post`. The cap defaults to 20 and is between 1 and 100.

### The signature (`adapters/cloudflare/hook-signature.ts`, relative imports only)

```ts
export type SignedDelivery =
	| { scheme: 'v1'; id: string; timestamp: number; signatures: readonly string[]; body: string }
	| { scheme: 'legacy'; signature: string; body: string };

/** A new secret: `whsec_` + base64 of 32 random bytes. */
export function newHookSecret(random?: RandomBytes): string;

/**
 * 'ok', or why not. v1: any `v1,<base64>` in the list matches HMAC-SHA256(key, `${id}.${ts}.${body}`),
 * compared with crypto.subtle.verify; |now − ts| ≤ toleranceSeconds. legacy: hex HMAC of the body.
 */
export function verifyDelivery(
	secret: string,
	delivery: SignedDelivery,
	now: Date
): Promise<'ok' | 'stale_signature' | 'invalid_signature'>;
```

A delivery's scheme must match its hook's. A `v1` delivery to the legacy URL, or a legacy one to an
issued hook's URL, is `invalid_signature`.

### Wire

`GET /api/agents/<id>/hooks?cursor=&limit=` (any member):

```json
{
	"items": [
		{
			"id": "3kq9m2v7x4t8w1hc",
			"url": "https://…/hooks/agents/<agentId>/3kq9m2v7x4t8w1hc",
			"givenTo": "Zapier: allotment form",
			"label": null,
			"trust": "instruction",
			"scope": { "tools": ["post"], "places": ["place:…"] },
			"dailyTurns": 20,
			"turnsToday": 2,
			"scheme": "v1",
			"issuedAt": "…",
			"revokedAt": null,
			"lastDeliveryAt": "…"
		}
	],
	"next": null
}
```

`turnsToday` and `lastDeliveryAt` are read from `item_author_idx`, so a list writes nothing.

`POST /api/agents/<id>/hooks` (admin) takes
`{ givenTo, label?, trust?: 'content' | 'instruction', tools?: string[], places?: string[], dailyTurns?: number }`.
It answers `201 { hook, secret, receipt }`. This is the only response that ever carries `secret`.
A place label not in the organisation is `400 invalid_hook` ("No place called … in this
organisation.").

`DELETE /api/agents/<id>/hooks/<hookId>` (admin) answers `200 { hook, receipt }`. A second call
answers with `receipt: null`, and an unknown hook is 404.

`GET /api/agents/<id>/hook` (admin) answers for the legacy hook only:
`{ url, secret, createdAt, trust: 'content', revokedAt }`. It is 404 when there is none. `POST` to
it is `410 gone`.

### Receiving a delivery

`POST /hooks/agents/<agentId>/<hookId>` (and the legacy `POST /hooks/agents/<agentId>`):

| Answer | Code                | When                                                                        |
| -----: | ------------------- | --------------------------------------------------------------------------- |
|    202 | —                   | Stored: `{ id, receiptId, duplicate: false, trust }`                        |
|    202 | —                   | Same `webhook-id` (legacy: same id or bytes), same bytes: `duplicate: true` |
|    400 | `invalid_arrival`   | A missing or malformed header, or an empty body                             |
|    401 | `invalid_signature` | The signature does not match, or the scheme is wrong for the URL            |
|    401 | `stale_signature`   | The timestamp is more than five minutes from the home's clock               |
|    404 | `hook_not_found`    | No such hook, or the agent was never born                                   |
|    409 | `conflict`          | Same `webhook-id`, different bytes; nothing stored                          |
|    410 | `hook_revoked`      | The hook was revoked                                                        |
|    413 | `too_large`         | Over 64 KiB                                                                 |

Every 4xx is permanent for the sender. A 5xx is safe to retry, because a redelivery is the same item.

### Home RPCs

Agent-id calls (deliveries and the consumer), on `AgentHome`:

```ts
/** One call: find the hook, check window and signature, store. */
receiveHook(input: {
	hookId: string | null;                  // null: the legacy URL
	delivery: SignedDelivery;
	at: Date;
}): Promise<
	| { ok: true; arrived: Arrived; hook: Pick<IssuedHook, 'id' | 'trust' | 'givenTo'>; capped: boolean }
	| { ok: false; reason: 'hook_not_found' | 'hook_revoked' | 'stale_signature'
	      | 'invalid_signature' | 'conflict' | 'invalid_arrival' }
>;

/** Replaces `admission`. Writes only a second path's `via` edge. */
admit(addressId: string, seen: {
	author: string;
	externalId: string;
	sender: string | null;
	authenticated: boolean;
	at: Date;
}): Promise<
	| { ok: true; address: IssuedAddress; organizationId: string; earlier: Arrived | null;
	    newPath: boolean }
	| { ok: false; reason: MailRefusal }
	| null                                  // no such address, or never born
	| 'unowned'
>;

/** `via` is required for email: admission is re-checked inside the transaction. */
arrive(arrival: HomeArrival): Promise<Arrived | { refused: MailRefusal } | null>;
```

```ts
// ports/agent-homes.ts
export interface HomeArrival {
	readonly draft: ItemDraft;
	readonly at: Date;
	/** Email only. The home re-runs `admits(address, sender, at, authenticated)`. */
	readonly via?: {
		readonly addressId: string;
		readonly sender: string | null;
		readonly authenticated: boolean;
	};
}
```

`arrive` sets `status = 'delivered'` when `draft.trust === 'instruction'` and the channel is
`email`. `receiveHook` sets it for an `instruction` hook under its cap, and sets
`status = 'refused'` with the cap's reason over it. Either one keeps the rows it wrote in memory for
the turn's meter (as `post` does), and arms the alarm.

Owner calls, through `AgentHomes` with a `HomeKey`:

```ts
issueHook(key, issue: HookIssue): { hook: IssuedHook; secret: string; receipt: Receipt };
hooks(key, cursor, limit): Page<IssuedHook & { turnsToday: number; lastDeliveryAt: Date | null }>;
revokeHook(key, hookId, change: { actor; at }): { hook: IssuedHook; receipt: Receipt | null };
legacyHook(key): { secret: string; createdAt: Date; revokedAt: Date | null } | null;
// removed: hookSecret, signingSecret, rotateHookSecret, admission
```

`HookIssue` is `HookIssueRequest` with the places resolved to ids, plus `id`, `secret`, `actor`, and
`at` made by the caller (`manage-hooks.ts`). It mirrors `AddressIssue`.

### Turn roots

```ts
// What the home will answer a turn for.
//   chat:     channel = 'chat' AND author <> the agent        (stage 6)
//   arrival:  channel <> 'chat' AND status IS NOT NULL         (stage 7)
private turnRoot(id: string): ItemRow | undefined;
```

`turnFor`, `markThinking`, `turnContext`, `propose`, and `settle` read through `turnRoot` in place of
`messageRow`. `markThinking` on an arrival writes `status` only (1 row). On chat it also moves `seq`
(2 rows), as now. `settle` on an arrival writes the root's status (1 row) and the reply as a chat
item with `cause_id` set to the arrival's id.

### Turn context

```ts
export type Initiator =
	| { readonly kind: 'member'; readonly key: `user:${string}` }
	| { readonly kind: 'address'; readonly key: `person:${string}`; readonly email: string }
	| {
			readonly kind: 'hook';
			readonly key: `hook:${string}`;
			readonly hookId: string;
			readonly revoked: boolean;
	  };

export interface TurnContext {
	readonly agent: TurnAgent;
	readonly message: {
		readonly id: string;
		readonly author: string; // was `user:${string}`
		readonly receiptId: string;
		readonly trust: Trust;
		readonly channel: 'chat' | 'email' | 'webhook';
	};
	readonly initiator: Initiator;
	readonly parts: readonly TurnPart[];
	readonly tainted: boolean;
	readonly action: Action | null;
	readonly meter: HomeMeter;
}

export interface ActionContext {
	readonly action: Action;
	readonly approval: Approval | null;
	readonly agent: TurnAgent;
	readonly initiator: Initiator; // new
	readonly channel: 'chat' | 'email' | 'webhook'; // new, for the meters
}

export const turnRules = {
	history: 10,
	inboxItems: 3,
	/** How far back a cold start looks for arrivals still waiting to be handed on. */
	arrivalRecoveryMs: 24 * 60 * 60 * 1000
} as const;
```

What each root reads (`turnParts`):

| Root           | Parts, oldest first                                                                                                                                                                                               | Tainted when                        |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Chat (stage 6) | Constitution; 9 chat items before it; up to 3 non-chat items since the previous chat message; the message                                                                                                         | A content part, or a tainted `self` |
| Email          | Constitution; the 9 chat items before it; the mail as `instruction` (`From`, subject, the body before any quote marker); the quoted rest as `content`, source `quoted in an email from <sender>`, if there is one | A quoted part, or a tainted `self`  |
| Webhook        | Constitution; the delivery as `instruction` (`Webhook "<givenTo>"`, subject, body)                                                                                                                                | Always                              |

```ts
// agents/domain/email.ts
/** The owner's words, and what they quoted or forwarded, split at the first marker. */
export function splitQuoted(body: string): { own: string; quoted: string | null };
// Markers, each at the start of a line: '>', /^On .+ wrote:$/, /-{2,}\s*Forwarded message/i,
// /^Begin forwarded message:/i, /-{2,}\s*Original Message/i.

// agents/domain/turn.ts
/** Stage 6's rule, plus: a webhook root is always tainted. */
export function turnTaint(root: { channel: string }, parts: readonly TurnPart[]): boolean;
```

`propose` recomputes the same `turnTaint` and ORs it with the consumer's word, as stage 6 does.

### Policy

```ts
export interface GateInput {
	readonly root: Trust;
	readonly count: number;
	readonly tool: string;
	readonly visibility: ForumVisibility | null;
	readonly tainted: boolean;
	readonly placeFound: boolean;
	readonly knownDestination: boolean;
	/** The hook's scope when the root came through one; null for chat and mail. */
	readonly scope: HookScope | null;
	/** The resolved place for a post. */
	readonly place: string | null;
}

export type Gate =
	| { readonly decision: 'run' }
	| { readonly decision: 'approval'; readonly reason: 'public' | 'new_destination' }
	| {
			readonly decision: 'refused';
			readonly reason: 'content_root' | 'too_many' | 'unknown_tool' | 'no_place' | 'outside_scope';
	  };

// In order: root not an instruction → content_root; more than one → too_many; unknown tool →
// unknown_tool; a post to no place → no_place; scope set and (tool ∉ scope.tools, or a post whose
// place ∉ scope.places) → outside_scope; public forum → approval public; tainted create_forum →
// approval new_destination; tainted post to a place with no completed action → approval
// new_destination; else run.
```

```ts
// agents/domain/action.ts
export const actionReasons = [ …stage 6, 'outside_scope', 'hook_revoked' ] as const;
// Action.initiator: `user:${string}` | `person:${string}` | `hook:${string}`
// actionReasonText('outside_scope') → "That is outside what this webhook may ask for."
// actionReasonText('hook_revoked')  → "The webhook that asked for this was revoked."
// actionReasonText('initiator_left') for an address → "The person who asked is no longer a member of this organisation." (unchanged words)
```

### Authority at execution

```ts
// agents/ports/memberships.ts
export interface Memberships {
	roleOf(organizationId: string, userId: string): Promise<string | null>;
	/** Whether this address is a member's verified email now. From the D1 primary. */
	isMemberAddress(organizationId: string, email: string): Promise<boolean>; // new
}

// agents/application/check-authority.ts
// member  → roleOf(...) !== null            else 'initiator_left'
// address → isMemberAddress(...)            else 'initiator_left'
// hook    → !initiator.revoked              else 'hook_revoked'
// then the approver, as stage 6           else 'approver_lost'
```

`membershipsFor(primary)` in `composition/turns.ts` implements `isMemberAddress` with the
membership reader's existing `isVerifiedMember`, on the `first-primary` session. It is one D1 read
per executed action rooted in mail, as stage 6's is per executed action rooted in chat.

### Message

```ts
export interface Message {
	…stage 6;
	/** On the agent's reply to a mail or a webhook: where the instruction came from. */
	readonly answering: { readonly channel: 'email' | 'webhook'; readonly label: string } | null;
}
```

`label` is the mail's subject (or "(no subject)"), or the hook's `givenTo`. It is written to the
reply's `meta` in the reply's insert, so it costs no row. The chat renders it above the reply:
"Answering your email “Create a forum”" or "Answering webhook Zapier: allotment form".

### Queue message

Unchanged: `{ v: 1, kind: 'turn', agentId, messageId, homeRows }`. `messageId` is the root item's id
for every channel. `homeRows` is what the arrival wrote.

### Meter points

```ts
export type MeterChannel = 'chat' | 'email' | 'webhook';

export type SecurityGate =
	| …stage 6
	| 'blocked_outside_scope'       // a proposal outside its hook's scope
	| 'arrival_refused'             // reason: invalid_signature | stale_signature | hook_revoked
	                                //   | hook_not_found | conflict | address_refused (arrive's re-check)
	| 'hook_cap'                    // a delivery stored refused, over the hook's daily cap
	| 'second_path'                 // a known message through another address
	| 'trust_not_upgraded';         // …whose own evidence would have made it an instruction
```

`authority_lost` gains the reason `hook_revoked`. The interaction point's shape is unchanged
apart from `channel`. Arrival points are written by the routes (`metersFor(env)`), with `tool` and
`actionId` null. None carries a body, a subject, an address, a hook secret, or a `webhook-id`.

## Queries that change

### Handing turns on (`deliverOutbox`)

```text
deliverOutbox:
  drain the outbox, as stage 9
  chat pass, as stage 9
  arrival pass:
    position = store.arrivalPosition ?? store.recoverArrivalPosition()
    for row in SELECT n, id, status FROM item
               WHERE n > ? AND channel <> 'chat' ORDER BY n LIMIT 50     -- primary key range
      if row.status = 'delivered':
        outcome = turns.begin(turnFor(row.id, arriveRows[row.id] ?? 0))   -- a throw stops here
        outcome ? store.settle(row.id, outcome) : store.markThinking(row.id)
      position = row.n
    repeat until a page comes back short

recoverArrivalPosition:
  read non-chat items by n descending, a page of 50 at a time, and stop at
    the first item with status set and status <> 'delivered'   → its n
    or the first item received before now − arrivalRecoveryMs → its n
    or the start                                               → 0
```

The forward read costs one row read per arrival since the last pass, and writes nothing. Recovery
is bounded by a day of arrivals. A turn-starting arrival older than that, still `delivered` after
the alarm gave up and the home slept a day, is not started. It stays visible in the inbox as not
answered (behavioural.md, "Cold start").

### The hook cap (`receiveHook`)

```sql
SELECT status, reason, received_at FROM item WHERE author = :hookAuthor ORDER BY n DESC LIMIT :cap
```

It reads through `item_author_idx`, at most `cap` rows, newest first, and counts in code: it stops
at the first row before the start of the UTC day; a delivery stored refused with the cap's own
reason means the cap was already reached; every other row with a status counts. As built, a turn
that was started and then refused (a budget, `outside_scope`) **counts**: it was started, and may
have called the model. The SQL first written here excluded every `refused` row, which would have let
a hook whose turns are all refused start any number of them. The day is the UTC day, as budgets are.

### Second path (`admit`, and `arrive` on a duplicate)

```sql
INSERT OR IGNORE INTO edge (from_key, kind, to_key, item_id, created_at)
VALUES ('item:' || :id, 'via', :addressTarget, :id, :at);
-- 2 rows when new (row + edge_to_idx), 0 when known
-- plus the address target's entity on first sight (1)
```

## Rows per statement (stage 7's paths)

| Statement                                     | Rows | Note                                                     |
| --------------------------------------------- | ---: | -------------------------------------------------------- |
| `INSERT item`, email or webhook, with status  |    5 | `status` is a column; no index covers it                 |
| `INSERT edge` (`via`)                         |    2 | Row and `edge_to_idx`; email only                        |
| `UPDATE item` `delivered → thinking`, arrival |    1 | No `seq` index entry                                     |
| `UPDATE item` → `answered`, arrival           |    1 | The same                                                 |
| `INSERT hook`                                 |    2 | Row and `hook_issued_at_id_idx`; per issue, not per turn |
| Everything in a turn after propose            | same | As stage 9                                               |

## Domain types

| Type                                                                  | Source                                                                        |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `IssuedHook`, `HookScope`, `HookIssueRequest`, `hookRules`            | `src/lib/modules/agents/domain/hook.ts` (rewritten; `readHookDelivery` stays) |
| `verifyDelivery`, `signV1`                                            | `src/lib/modules/agents/adapters/cloudflare/hook-signature.ts` (new)          |
| `SignedDelivery`, `HookRefusal`, `newHookSecret`, `newHookId`         | `src/lib/modules/agents/domain/hook.ts` (re-exported by `hook-signature.ts`)  |
| `splitQuoted`                                                         | `src/lib/modules/agents/domain/email.ts`                                      |
| `Initiator`, `turnTaint`, `TurnContext`, `turnRules`                  | `src/lib/modules/agents/domain/turn.ts`                                       |
| `GateInput.scope`, `Gate` (`outside_scope`)                           | `src/lib/modules/agents/domain/policy.ts`                                     |
| `actionReasons` (`outside_scope`, `hook_revoked`), `Action.initiator` | `src/lib/modules/agents/domain/action.ts`                                     |
| `Message.answering`                                                   | `src/lib/modules/agents/domain/message.ts`                                    |
| `HomeArrival.via`, hook RPCs, `admit`                                 | `src/lib/modules/agents/ports/agent-homes.ts`                                 |
| `ActionContext.initiator`, `.channel`                                 | `src/lib/modules/agents/ports/turn-homes.ts`                                  |
| `Memberships.isMemberAddress`                                         | `src/lib/modules/agents/ports/memberships.ts`                                 |
| `MeterChannel`, `SecurityGate`                                        | `src/lib/composition/meters.ts`                                               |
| Removed: `HookVerifier`, `HookSecret`, `rotateHook`                   | `ports/arrivals.ts`, `ports/agent-homes.ts`, `application/rotate-hook.ts`     |

## As built (workstream A)

Where the home's code settled a detail this document left open, or differs from it:

- **`SignedDelivery` and `newHookSecret` live in `domain/hook.ts`.** The port (`HookDeliveryInput`)
  needs the type, and `manage-hooks.ts` needs the secret and id generators; neither may import an
  adapter. `hook-signature.ts` re-exports them.
- **Port names.** `AgentHomes.admit(agentId, addressId, seen: MailSeen)` answers
  `Admission | null`, where `Admission` is the `ok`/refusal union above (`unowned` is adopted in the
  adapter). `AgentHomes.arrive` answers `ArriveResult` (`Arrived | { refused }`).
  `AgentHomes.receiveHook(agentId, HookDeliveryInput)` never throws: an unborn agent is
  `hook_not_found`. `hooks` pages `ListedHook`; `legacyHook` answers `LegacyHook`. `revokeHook`
  throws `HookNotFoundError` (`hook_not_found`, 404); `parseHookIssue` throws
  `InvalidHookRequestError` (`invalid_hook`, 400).
- **`via` is optional on `arrive`.** Without it nothing is re-checked and the item never starts a
  turn: only owner mail `via` an issued address is stored `delivered`. When `via` is given, the
  address's `via` edge is written with the item, so `receive-email.ts` need not put it in
  `draft.edges` (a duplicate is ignored).
- **An arrival's refusal is told in chat.** A chat root shows its refusal on the message itself; an
  arrival's words are not in the chat. So a refused or failed `settle`, and a `propose` refused by
  the gate (`outside_scope`, …), on an arrival root also write a reply (the reason, as `self`, with
  `answering`), caused by the refusal receipt. That path writes 11 rows more than chat's; it is a
  refusal, not one of the measured journeys.
- **Conflict is `v1` only.** The legacy hook keeps its old rule: the same payload `id` (or the same
  bytes) is the same item, whatever the bytes.
- **The legacy hook's list entry** shows `turnsToday: 0` and `lastDeliveryAt: null`: its deliveries
  are authored by whatever `source` each named, so no one index range finds them.
- **Rows, measured** (`rows-per-turn.test.ts`, replayed in Miniflare, a later turn): owner mail plain
  24 + 7 = 31 (arrive 11, hand-on 1, settle 12); owner mail forum 33 + 7 = 40; `instruction`
  webhook plain 21 + 7 = 28 (arrive 8); webhook post 30 + 7 = 37; `content` webhook 8; second path
  3 the first time; redelivery and replay 0; owner mail copied to one other person 27 home (34 with
  the ledger, the friend's entity at first sight included). Chat stays 24 + 7 and 33 + 7.

## As built (workstream B)

Where the edges settled a detail this document left open:

- **Places for a hook's scope** are resolved by `manage-hooks.ts` through a `HookPlaces` dependency
  (`resolve(organizationId, place)`), wired in composition (`agentsFor` in `agents-api.ts`, through
  the places module, as the consumer resolves a post's place). Two labels for one place are one
  place. The error names the label: "No place called … in this organisation."
- **The edge refuses before the home is called**: a URL agent id that is not an agent id, or a hook
  id that is not one (including `legacy` at an issued hook's URL, so the legacy secret answers only
  at its old URL), is `404 hook_not_found`; a `Content-Length` or body over 64 KiB is `413`; a
  missing or malformed header, or an empty body, is `400 invalid_arrival`; a timestamp outside the
  window is `401 stale_signature`. A delivery with no v1 header and an `x-webhook-signature` is
  passed on as `legacy`, for the home to refuse at an issued hook's URL.
- **Arrival points.** `arrival_refused` is written for `invalid_signature`, `stale_signature`,
  `hook_revoked`, `hook_not_found`, and `conflict` (webhook), and `address_refused` (mail refused
  by `arrive`'s re-check), only when the URL names a well-formed agent id. `invalid_arrival` and
  `too_large` write none. `hook_cap` is written once, for the delivery that was stored refused, not
  for its redelivery. `second_path` is also written when two copies race past `admit` and `arrive`
  finds the first item.
- **The consumer ORs taint for a webhook root** (`tainted || channel === 'webhook'`) before
  `propose`, as the home does, so neither side alone can loosen it.
- **`ReceiveEmailResult`** carries `agentId`, `secondPath`, and `trustNotUpgraded` for the route's
  points, and `rechecked` on a refusal from `arrive`. None of it reaches the wire.
- **The agent page** lists hooks to every member, shows a new hook's secret once after issuing, and
  keeps "Show secret" for an admin on the legacy hook only (it reads `GET /api/agents/<id>/hook`).
- **Not moved by B:** `scripts/send-agent-webhook.ts` signed the legacy way. Workstream C moved
  it to Standard Webhooks v1 against an issued hook, keeping `--legacy` (plan.md, "As built
  (workstream C)").

## Data-migration safety

### Migration 9 is all or nothing

Like every home migration, it runs in one `transactionSync` with its `schema_version` write. It
creates one table and one index, and copies at most one row. A home born after stage 7 has no
secret, so it copies nothing. Production's home runs migrations 6, 7, 8, and 9 in order on its first
wake after the deploy, each in its own transaction. The migration test starts from versions 5, 7,
and 8, each with and without a secret and its rotation receipt.

### Nothing is deleted

The `secret` row stays until an admin revokes the legacy hook. Items, edges, and receipts are not
rewritten. Items the old secret stored keep their `instruction` trust, but they never started turns
and never will (their `status` is NULL), so the change only matters if a later chat turn reads one
as one of its three inbox items. Even then, an `instruction` part does not taint, which is how stage
6 treated them.

### Rolling back to stage 9 code

- **A home at migration 9.** Stage 9's `migrate` finds nothing to do. The `hook` table is ignored.
  The legacy URL verifies against the `secret` row as before, with `instruction` trust, as before
  stage 7. Issued hooks stop working, and their senders get 404 from a route that no longer exists.
- **Arrivals left `delivered` or `thinking`.** Stage 9's turn RPCs ignore non-chat items, so they
  are never answered. The owner resends them in chat.
- **Actions with a `person:` or `hook:` initiator** waiting for approval are refused
  `initiator_left` by stage 9's `checkAuthority` if granted. That is safe.
- **Replies with `answering` in their meta** show as plain replies.

Rolling back is safe, and like any deploy it needs Sam's OK.

### Unborn objects

Rule 11 is unchanged. A delivery to an unborn agent's hook answers 404 and writes nothing:
`receiveHook` checks `born` before it reads the `hook` table, as `admission` does today.
