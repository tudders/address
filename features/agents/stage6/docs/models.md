# Agents — stage 6 model diff

Global model: [`docs/project/model.md`](../../../../docs/project/model.md). Agent gains **actions**
and **approvals**; the agent's own words gain the trust **`self`**. Place gains a permanent id, an
optional organisation-scoped label, and actions committed by id.

## Entities

| Entity       | Owner       | Store                                                      | Lifecycle in this stage                                                                                              | Access                                                                 |
| ------------ | ----------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Action       | `agents`    | Home SQLite `action`                                       | Written by `propose` before dispatch; `ready` or `awaiting_approval`, then `completed`, `refused`, or `failed`, once | Owning organisation reads; only the consumer and an approval change it |
| Approval     | `agents`    | Home SQLite `approval`                                     | `pending` on propose; `granted` or `revoked` once, by an admin                                                       | Members read; admins (`agent: manage`) resolve                         |
| Place id     | `places`    | D1 `place_listing.id`, the place's home                    | Unchanged: allocated at creation (by the action, for an agent's forum), permanent                                    | As the place                                                           |
| Place label  | `places`    | D1 `place_listing.slug`, home `place.slug` (both nullable) | Set at creation or never; unique per organisation                                                                    | As the place                                                           |
| Place action | `places`    | Place SQLite `receipt.action_id`, `receipt.input_hash`     | Written with the result's receipt, in the same transaction; never changed                                            | As the place's receipts                                                |
| Birth key    | `agents`    | D1 `agent_listing.birth_key`                               | Written with the listing; permanent                                                                                  | The birth use case only                                                |
| Turn message | `agents`    | Queue `address-turns`                                      | Sent by the home's alarm; acknowledged by the consumer, retried at most three times                                  | The consumer only                                                      |
| Meter point  | composition | Analytics Engine `address_meters`                          | Written once per event, fire-and-forget                                                                              | Sam, through the SQL API                                               |

Coordination: the home is single-threaded. `propose`, `complete`, and `resolveApproval` each read
and write inside one `transactionSync`, so two deliveries cannot both record an action or both
complete one. The place checks `(actor, action_id)` inside the transaction that writes the result.

## Receipts

New in the home: a completion receipt per action, and `grant` and `revoke`. Every receipt gains an
optional `actionId`.

| When                     | Home receipt                                                                                         | Place receipt                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Forum created            | `create place:<id>`, actor `agent:<id>`, result `ok`, cause the instruction (or the grant), action A | `create place:<id>`, actor `agent:<id>`, action A, hash                                                            |
| Post made                | `post place:<id>/post/<postId>`, actor `agent:<id>`, action A                                        | `post place:<id>/post/<postId>`, action A (with `create place:<id>/thread/<t>` before it when a thread is started) |
| Forum reused             | `find place:<id>`, actor `agent:<id>`, result `ok`, action A                                         | none                                                                                                               |
| Action refused           | the action's verb and target, result `refused`, action A                                             | none                                                                                                               |
| Action failed (conflict) | the action's verb and target, result `failed`, action A                                              | none                                                                                                               |
| Approval granted         | `grant agent:<id>/approval/<approvalId>`, actor `user:<admin>`, cause the instruction                | none                                                                                                               |
| Approval revoked         | `revoke agent:<id>/approval/<approvalId>`, actor `user:<admin>`, cause the instruction               | none                                                                                                               |
| Reply (each turn)        | `post agent:<id>/message/<replyId>`, as stage 2; after an action, caused by its completion receipt   | none                                                                                                               |

A grant's action completes with its receipt caused by the grant, so the chain reads instruction →
grant → create, with the root still the owner's message. The place's receipt has no cause in the
home; the action id is the only join, and it reveals nothing private.

## Home migration 7

```sql
-- The action a turn proposed, recorded before it is dispatched (ADR 0005 rule 5b).
CREATE TABLE action (
	id TEXT PRIMARY KEY,                          -- the action id, 26 characters (ADR 0007 format)
	message_id TEXT NOT NULL REFERENCES item (id), -- the instruction being answered
	cause_receipt_id TEXT NOT NULL REFERENCES receipt (id),
	initiator TEXT NOT NULL,                      -- user:<id>
	tool TEXT NOT NULL,                           -- create_forum | post | unknown (refused)
	destination TEXT,                             -- place:<uuid>, allocated here for create_forum;
	                                              -- null only when refused before naming a place
	visibility TEXT,                              -- organisation | public; create_forum only
	input TEXT NOT NULL,                          -- canonical JSON of the agreed input
	input_hash TEXT NOT NULL,                     -- sha-256 of `input`
	tainted INTEGER NOT NULL,
	status TEXT NOT NULL,                         -- awaiting_approval | ready | completed | refused | failed
	reason TEXT,                                  -- refusal or failure code
	result TEXT,                                  -- JSON ActionResult, once completed
	receipt_id TEXT REFERENCES receipt (id),      -- the completion receipt
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);
-- One action per turn: the count bound, and what makes `propose` idempotent.
CREATE UNIQUE INDEX action_message_idx ON action (message_id);
-- "Has this agent acted on this place?" for rule 5b's known destinations.
CREATE INDEX action_destination_idx ON action (destination) WHERE status = 'completed';

CREATE TABLE approval (
	id TEXT PRIMARY KEY,
	action_id TEXT NOT NULL UNIQUE REFERENCES action (id),
	reason TEXT NOT NULL,                         -- public | new_destination
	status TEXT NOT NULL,                         -- pending | granted | revoked
	requested_at INTEGER NOT NULL,
	resolved_by TEXT,                             -- user:<id>
	resolved_at INTEGER,
	receipt_id TEXT REFERENCES receipt (id)       -- the grant or revoke receipt
);
CREATE INDEX approval_pending_idx ON approval (requested_at, id) WHERE status = 'pending';

ALTER TABLE receipt ADD COLUMN action_id TEXT;

-- The agent's own words are `self`, not `content` (ADR 0005, amended). One home in production.
UPDATE item SET trust = 'self'
WHERE channel = 'chat' AND author = (SELECT 'agent:' || agent_id FROM profile);
```

The outbox gains a kind: `action` (`{ actionId }`), written by a grant. The `turn` payload gains
`rows`, the rows the post wrote, so the turn message can carry them.

## Place migration 2

`PlaceStore` moves from `IF NOT EXISTS` on every wake to an ordered list with a stored version, as
`AgentStore` has. Version 1 is today's schema. It still runs only for a born place (rule 11).

```sql
-- The label is optional. One row, so the rebuild is one row.
CREATE TABLE place_new (... same columns ..., slug TEXT);   -- no NOT NULL on slug
INSERT INTO place_new SELECT * FROM place;
DROP TABLE place;
ALTER TABLE place_new RENAME TO place;

ALTER TABLE receipt ADD COLUMN action_id TEXT;
ALTER TABLE receipt ADD COLUMN input_hash TEXT;
-- The retry key: one actor's action id names one result, for ever.
CREATE UNIQUE INDEX receipt_action_idx ON receipt (actor, action_id) WHERE action_id IS NOT NULL;
```

New receipts target `place:<placeId>`, `place:<placeId>/thread/<threadId>`, and
`place:<placeId>/post/<postId>`. Receipts already written keep their slug targets. A retried `open`
finds the first `create` receipt by order, not by target.

## D1 migrations

```sql
-- 0013 (places, drizzle/0013_unusual_betty_brant.sql): labels are scoped to the organisation.
-- Drizzle rebuilds place_listing to drop NOT NULL on slug (the rebuild drops the old index with the
-- old table); the new index leads with slug so an old public link resolves from it too.
DROP INDEX place_listing_slug_idx;
CREATE UNIQUE INDEX place_listing_slug_organization_id_idx ON place_listing (slug, organization_id);

-- 0014 (agents): a retried birth finds its agent.
ALTER TABLE agent_listing ADD birth_key text;
CREATE UNIQUE INDEX agent_listing_birth_key_idx ON agent_listing (born_by_user_id, birth_key);
```

SQLite treats nulls as distinct, so places without a label and births without a key never collide.

## Ledger

No schema change. `reserve` and `settle` answer with `meter: { rowsWritten, databaseSize }`, read
from the cursors and `ctx.storage.sql.databaseSize`. `Thought` gains
`meter: { ledgerRowsWritten, ledgerBytes }`, summed over every attempt.

## Shapes

### Model answer (the proposal)

What the turn's instructions ask for, and what the fake model returns. Parsed by
`agents/domain/proposal.ts`; anything else is a plain reply.

```ts
type ModelAnswer = {
	say: string; // the reply to the owner, at most messageRules.bodyMax
	actions?: readonly Proposal[]; // stage 6 runs at most one
};
type Proposal =
	| { tool: 'create_forum'; title: string; visibility?: 'organisation' | 'public' }
	| { tool: 'post'; place: string; body: string; title?: string; thread?: string }
	| { tool: 'unknown' }; // any other tool: kept so the home refuses it, without the model's name for it
// `place` is `place:<id>` or a label in the organisation. Without `thread`, a post starts a thread
// titled `title` (default: the body's first line, cut to placeRules.threadTitleMax).
```

The fake model recognises `Create a [public] forum called <title>` and `Post "<body>" in <forum>`,
and otherwise answers as the stage 3 rehearsal does.

### Action

```ts
type ActionStatus = 'awaiting_approval' | 'ready' | 'completed' | 'refused' | 'failed';
type ActionTool = 'create_forum' | 'post';

interface Action {
	readonly id: string;
	readonly messageId: string;
	readonly initiator: `user:${string}`;
	readonly tool: ActionTool | 'unknown'; // unknown: a tool the agent lacks, recorded and refused
	readonly destination: `place:${string}` | null; // null: refused before it named a place
	readonly visibility: 'organisation' | 'public' | null;
	readonly input: ActionInput; // canonical; hashed as inputHash
	readonly inputHash: string;
	readonly tainted: boolean;
	readonly status: ActionStatus;
	readonly reason: ActionReason | null;
	readonly result: ActionResult | null;
	readonly receiptId: string | null;
	readonly createdAt: Date;
	readonly updatedAt: Date;
}

type ActionInput =
	| { tool: 'create_forum'; title: string; visibility: 'organisation' | 'public' }
	| {
			tool: 'post';
			placeId: string | null;
			threadId: string | null;
			title: string | null;
			body: string;
	  }
	| { tool: 'unknown' };

type ActionResult =
	| { kind: 'created'; placeId: string; placeReceiptId: string }
	| { kind: 'reused'; placeId: string }
	| { kind: 'posted'; placeId: string; threadId: string; postId: string; placeReceiptId: string };

type ActionReason =
	| 'content_root' // the cause is not an instruction
	| 'too_many' // more than one action in a turn
	| 'unknown_tool'
	| 'approval_revoked'
	| 'initiator_left'
	| 'approver_lost'
	| 'conflict' // the place holds this id with another input
	| 'no_place'; // a post names a place the organisation does not have
```

The place id for `create_forum` is allocated by `propose` (a UUID, as every place id is) and stored
as the destination, so every attempt names the same place. The forum's label is
`labelFrom(title)` from the places domain (lower case, words joined by single hyphens, cut to
`placeRules.slugMax`), applied at dispatch; it follows from the title, so the hash need not hold it.
A post's missing thread title is defaulted by the place, from the body's first line.

### Policy (rule 5b)

```ts
const actionRules = { perTurn: 1, tools: ['create_forum', 'post'] } as const;

type Gate =
	| { decision: 'run' }
	| { decision: 'approval'; reason: 'public' | 'new_destination' }
	| { decision: 'refused'; reason: 'content_root' | 'too_many' | 'unknown_tool' | 'no_place' };

// In order: root not an instruction → refused; more than perTurn → refused; unknown tool → refused;
// a post to no place → refused (no_place); public forum → approval (public); tainted and create_forum → approval (new_destination);
// tainted and a post to a place with no completed action → approval (new_destination); else run.
```

### Approval

```ts
interface Approval {
	readonly id: string;
	readonly actionId: string;
	readonly reason: 'public' | 'new_destination';
	readonly status: 'pending' | 'granted' | 'revoked';
	readonly requestedAt: Date;
	readonly resolvedBy: `user:${string}` | null;
	readonly resolvedAt: Date | null;
	readonly receiptId: string | null;
}
```

On the wire (`GET /api/agents/<id>/approvals?status=pending&cursor=&limit=`):

```json
{
	"items": [
		{
			"id": "…",
			"status": "pending",
			"reason": "public",
			"tainted": false,
			"action": {
				"id": "…",
				"tool": "create_forum",
				"summary": "Create the public forum Seed Library",
				"destination": "place:…",
				"initiator": "user:…"
			},
			"requestedAt": "…",
			"resolvedBy": null,
			"resolvedAt": null
		}
	],
	"next": null
}
```

`POST /api/agents/<id>/approvals/<approvalId>` takes `{ "decision": "grant" | "revoke" }` and
nothing else. 200 `{ approval, action }`; the same decision again returns the same; the other
decision is 409 `conflict`; a `user` member is 403 `forbidden`; another organisation's agent or an
unknown approval is 404 `not_found`.

### Trust

```ts
// agents/domain/item.ts
export const trustLevels = ['instruction', 'content', 'self'] as const;
// trustOf({ kind: 'self' }) === 'self'

// thinking/domain/prompt.ts
export type Trust = 'instruction' | 'content' | 'self';
export interface SelfPart {
	readonly trust: 'self';
	readonly content: string;
}
// spotlight: role 'assistant', never wrapped. screenParts: never screened.
```

`InstructionPart.role` loses `'assistant'`: the agent's earlier words are `self`, never an
instruction.

### Turn context

What `home.turnContext(messageId)` returns, and the consumer maps to `PromptPart`s.

```ts
interface TurnContext {
	readonly agent: {
		id: string;
		name: string;
		purpose: string;
		organizationId: string;
		jurisdiction: string | null;
	};
	readonly message: { id: string; author: `user:${string}`; receiptId: string; trust: Trust };
	readonly parts: readonly TurnPart[]; // oldest first; ends with the message
	readonly tainted: boolean;
	readonly action: Action | null; // already proposed for this message: resume, don't think
	readonly meter: HomeMeter;
}
type TurnPart =
	| { trust: 'instruction'; role: 'system' | 'user'; text: string }
	| { trust: 'self'; text: string; tainted: boolean }
	| { trust: 'content'; source: string; text: string };

const turnRules = { history: 10, inboxItems: 3 } as const;

interface HomeMeter {
	readonly rowsWritten: number;
	readonly databaseSize: number;
}
```

The first part is the agent's constitution (`instruction`, `system`): its name, purpose, the two
tools, and the answer shape.

### Home RPCs (internal; agent id only, refuse an unborn home)

```ts
turnContext(messageId): TurnContext | null;          // null: settled or unknown
actionContext(actionId): { action: Action; approval: Approval | null; agent: TurnContext['agent'] } | null;
propose(messageId, proposals: readonly ResolvedProposal[], tainted: boolean):
	{ action: Action; gate: Gate; approval: Approval | null; reply: Message | null; meter: HomeMeter } | null;
	// null: unknown message, the agent's own, or settled with no action
complete(actionId, outcome: { ok: true; result: ActionResult } | { ok: false; reason: ActionReason; failed?: boolean }, say: string):
	{ action: Action; receipt: Receipt; reply: Message | null; meter: HomeMeter } | null;   // idempotent
	// null: unknown action, or one still awaiting approval. reply null: an action an admin revoked.
settle(messageId, outcome): Settled | null;            // unchanged; gains meter
```

`ResolvedProposal` is a `Proposal` whose `post.place` the consumer has resolved to a place id in the
agent's organisation (one D1 read for a label), or to `null` when there is none; the home then
records the action `refused` with `no_place`.

Organisation-scoped, through `AgentHomes` like every owner call:

```ts
approvals(key, status, cursor, limit): Page<ApprovalView>;
resolveApproval(key, approvalId, { decision: 'grant' | 'revoke'; actor: `user:${string}`; at: Date }):
	{ approval: Approval; action: Action; fresh: boolean } | 'conflict' | null;
	// fresh: this call decided (false for the same decision again), so the security point counts once
birthOf(agentId): { profile; receipt: Receipt; ownerAddress: IssuedAddress } | null;   // birth reconciliation
```

### Place actions

```ts
// places/ports/place-homes.ts
interface PlaceAction {
	readonly id: string;
	readonly inputHash: string;
}
// PlaceOpening, ThreadStart, Reply gain `action?: PlaceAction`. A matching (actor, action.id)
// returns the first result; a different hash returns { ok: false, reason: 'conflict' }.

// places/ports/place-directory.ts
claim(listing): Promise<'claimed' | 'exists' | 'taken'>; // exists: this place id is already listed
findById(placeId): Promise<PlaceListing | null>;
findBySlug(slug, organizationId: string | null): Promise<PlaceListing | null>;
// The viewer's organisation's place with that label, else the oldest public place with it.

// places/application/create-place.ts
interface CreatePlaceInput {
	// …as before, plus:
	readonly placeId?: string; // from the action; a fresh one otherwise
	readonly slug?: string; // optional label
	readonly action?: PlaceAction;
	readonly ifLabelTaken?: 'refuse' | 'reuse'; // default refuse
}
// Result gains `reused: boolean`. On a home that throws, `homes.profile(placeId)` is read before the
// claim is released: a home that opened is a success.
```

A path segment is a place id when it is a UUID (every place has one). `parsePlaceRequest` refuses a
label shaped like a UUID, so the two never meet.

As built (workstream A), the exact shapes C and B call:

```ts
// places/ports/place-homes.ts — results are values, because classes do not cross the RPC.
type OpenResult = { ok: true; receipt: PlaceReceipt } | { ok: false; reason: 'conflict' };
type ThreadStartResult =
	| { ok: true; thread: Thread; post: Post; receipts: readonly PlaceReceipt[] }
	| { ok: false; reason: 'conflict' };
type ReplyResult =
	| { ok: true; post: Post; receipt: PlaceReceipt }
	| { ok: false; reason: 'no_thread' | 'no_parent' | 'conflict' };
// PlaceReceipt gains `actionId: string | null`. A started thread's action rides on its `post`
// receipt (the unique index allows one receipt per actor and action); its `create` carries none.

// places/server.ts — createPlaces(env)
create(input: CreatePlaceInput): Promise<Result<CreatedPlace>>;
// CreatedPlace = { listing; receipt: PlaceReceipt | null; reused: boolean }; receipt is null only
// when reused (the place wrote nothing).
open(viewer: Viewer, ref: string): Promise<Result<OpenedPlace>>; // ref: id, `place:<id>`, or label
// OpenedPlace:
startThread(draft: { title?: string | null; body: string }, action?: PlaceAction):
	Promise<Result<{ thread: Thread; post: Post; receipt: PlaceReceipt }>>; // null title: first line
reply(threadId: string, draft: { body: string; replyTo?: string | null }, action?: PlaceAction):
	Promise<Result<{ post: Post; receipt: PlaceReceipt }>>;
// A changed input is `ActionConflictError` (code `conflict`, 409). `listing.organizationId` says
// whether a label resolved to the agent's own organisation (a public place elsewhere may answer).

// places/client.ts (pure): labelFrom(title): Slug | null — null when nothing usable is left;
// placeRefOf(value): { placeId } | { slug } | null; isPlaceId(value).

// composition/actor.ts — the viewer for an agent's own turn, from the organisation its home
// reports; no D1 read.
agentActor(organizationId: string, agentId: string): Viewer;
```

On the wire the label keeps the field name `slug` (`POST /api/places` body, listings, and the place
description, which gains `placeId`). The label is optional in the API and the form.

### Queue message

```ts
type TurnMessage =
	| { v: 1; kind: 'turn'; agentId: string; messageId: string; homeRows: number }
	| { v: 1; kind: 'action'; agentId: string; actionId: string; homeRows: number };
// homeRows: what the home wrote for this message before sending it (the post, then delivery).
// Pointers only: no body, no organisation, no key.
```

Queue `address-turns`: producer binding `TURNS`; consumer `max_concurrency: 1`,
`max_batch_size: 6`, `max_retries: 3`. The `queue()` handler in `worker.js` posts each message to
`/hooks/turns` with `x-turn-token` (random per call, passed only in that call's env),
`x-turn-attempt`, and `x-turn-final`. 200 acknowledges; anything else retries with a delay of
`2^attempt` seconds; a malformed message is acknowledged and logged. On the final attempt the route
settles the message `failed` instead of failing.

### Meter points

Dataset `address_meters`, binding `METRICS`. `index1` is the agent id. Blobs are short enums and
opaque ids only.

**`interaction`** — one per turn outcome, and one per completed action:

| Field   | Values                                                                                                                                                                                                                      |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| blobs   | `interaction`, channel (`chat`), phase (`turn` \| `action`), outcome (`answered` \| `refused` \| `failed` \| `approval` \| `completed` \| `reused`), refusal code, tainted (`0`/`1`), tool, model id, message id, action id |
| doubles | home rows written, ledger rows written, home bytes, home bytes delta, ledger bytes, model attempts, Queue attempt, owner-paid µUSD, estimated platform-paid µUSD, latency ms                                                |

For `phase: action`, rows are summed over the whole turn: `homeRows` from the message, then every
home and ledger call the consumer made for it.

**`security`** — one per gate decision:

| Field   | Values                                                                                                                                                                                                                       |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| blobs   | `security`, channel, gate result (`allowed` \| `approval_requested` \| `blocked_tainted_policy` \| `blocked_content_root` \| `approval_granted` \| `approval_revoked` \| `authority_lost`), tool, tainted, reason, action id |
| doubles | count (1), suspect screenings in the turn                                                                                                                                                                                    |

Owner-paid is the thought's recorded cost when it ran on the agent's key, else 0. Platform-paid is
estimated from `platformPrices` in `composition/meters.ts`: SQLite rows written $1.00 per million,
Durable Object requests $0.15 per million, Queue operations $0.40 per million (three per message), D1
rows written $1.00 per million. The table carries its date and source.

### Birth

```ts
// POST /api/agents body: { name, purpose, clientId? }, clientId as messageRules (1–64 of [A-Za-z0-9_-])
interface BirthAgentInput {
	// …as before, plus:
	readonly clientId?: string;
}
// AgentDirectory gains findByBirthKey(userId, key) and register(listing & { birthKey }).
// A retry answers 201 with the first response's body; a changed name or purpose is 409 `conflict`,
// compared against the home's birth receipt hash.
```

### As built (workstream C, 2026-12-12)

Where the code is more specific than the shapes above:

- **Entry points.** The consumer reaches the internal RPCs through `turnHomesFor(env)` (port
  `TurnHomes`, `agents/ports/turn-homes.ts`): `turnContext`, `actionContext`, `propose`, `complete`,
  `settle`, each by agent id. The owner-scoped `approvals`, `resolveApproval`, and `birthOf` are on
  `AgentHomes`.
- **`Turns` gains `act(ActionTurn)`.** The alarm hands a granted action (`action` outbox item) to it;
  `queueTurns` sends `kind: 'action'`, the dev placeholder drops it. `Turn` carries `homeRows`. The
  alarm marks a message `thinking` before handing it on, so those rows are counted; a hand-on that
  throws leaves it `thinking` and retries.
- **Refused at propose** (`content_root`, `too_many`, `unknown_tool`, `no_place`): the action's
  refused receipt (with its action id, caused by the instruction) is the only receipt, and the
  message settles `refused` with the reason's words. No reply is written.
- **Waiting**: the message settles `answered` with a reply saying an admin must approve it. The
  `grant` and `revoke` receipts carry the action id. A revoke's receipt is also the action's
  receipt; it writes no reply.
- **Completion**: a reused forum's place becomes the action's destination, so later tainted posts
  there count as a known place. When the message is still open, it settles `answered`, or `refused`
  or `failed` with the reason's words; the reply is always written (the reason's words when `say` is
  empty).
- **Authority.** The rule is `checkAuthority` (`agents/application/check-authority.ts`), over a
  `Memberships` port that composition implements with a `first-primary` D1 read; the consumer calls
  it before dispatch.
- **What a turn reads.** Nine chat messages before the message, plus the message (ten), and up to
  three non-chat items that arrived between the previous chat message and this one. Each part is cut
  at 8,000 characters (the inbox keeps the whole item). A tainted reply is marked in the item's
  `meta` (`{ "tainted": true }`); no column was added.
- **Meters.** `HomeMeter.rowsWritten` is the sum of the Durable Object cursor's `rowsWritten` for
  the call.

## Domain types

| Type                                                                             | Source                                                              |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `Action`, `ActionInput`, `ActionResult`, `ActionReason`                          | `src/lib/modules/agents/domain/action.ts`                           |
| `Approval`, `approvalDecisions`                                                  | `src/lib/modules/agents/domain/approval.ts`                         |
| `Gate`, `gateFor`, `actionRules`                                                 | `src/lib/modules/agents/domain/policy.ts`                           |
| `checkAuthority`, `Memberships`                                                  | `src/lib/modules/agents/application/check-authority.ts`             |
| `TurnHomes`, `Proposed`, `Completed`, `ActionContext`                            | `src/lib/modules/agents/ports/turn-homes.ts`                        |
| `ModelAnswer`, `Proposal`, `parseAnswer`, `turnInstructions`                     | `src/lib/modules/agents/domain/proposal.ts`                         |
| `TurnContext`, `TurnPart`, `turnRules`                                           | `src/lib/modules/agents/domain/turn.ts`                             |
| `Trust` (`self`)                                                                 | `src/lib/modules/agents/domain/item.ts`                             |
| `TurnMessage`, `queueTurns`                                                      | `src/lib/modules/agents/adapters/cloudflare/queue-turns.ts`         |
| `SelfPart`, `Thought.meter`                                                      | `src/lib/modules/thinking/domain/prompt.ts`, `application/think.ts` |
| `PlaceAction`, `ReplyResult` (`conflict`)                                        | `src/lib/modules/places/ports/place-homes.ts`                       |
| `PlaceAddress` (`place:<id>`), `parsePlaceRequest` (optional label), `labelFrom` | `src/lib/modules/places/domain/place.ts`                            |
| `MeterPoint`, `platformPrices`                                                   | `src/lib/composition/meters.ts`                                     |
