# Agents — stage 8 model diff

Global model: [`docs/project/model.md`](../../../../docs/project/model.md). **No change to what is
stored.** Stage 8 adds things that live only in memory or on the wire: a **live socket** (a viewer's
open connection to an agent's home), **frames** pushed on it, **token previews** of a reply being
written, and **cursors** that name their agent. The home gets no migration: it stays at home
migration 10 (the scan fixes), and the next one, 11, is the recall stage's (R1). The ledger and
rollup do not change. Everything is built on stage 7 **as built** (commit `c187e92`; turn roots,
`Message.answering`, `ListedHook`) and on the scan fixes (commit `9ebd55f`,
[`scan-budget.md`](../../../../docs/architecture/scan-budget.md)). Reconciled with both on
2026-12-12 ([`plan.md`](plan.md), "Reconciled 2026-12-12").

## Entities

| Entity              | Owner                                 | Store                                                                                                       | Lifecycle in this stage                                                                                                                  | Access                                                                                              |
| ------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Live socket         | `agents`                              | The home's hibernatable sockets (`ctx.acceptWebSocket`), tag `viewer:<userId>`, attachment `LiveAttachment` | Accepted at upgrade. Closed by the viewer, at its lease end (`4001`), on membership loss (`4403`), when replaced (`4002`), or by a reset | The viewer it was accepted for; checked by the route (session, member row) and the home (ownership) |
| Lease               | `agents`                              | The socket's attachment (`until`)                                                                           | Set at upgrade to 15 minutes, or the session's expiry if sooner. Never extended: a reconnect gets a new one                              | The home reads it before every send                                                                 |
| Frame               | `agents`                              | Not stored: sent once to each open socket                                                                   | Made from a committed change (`message`, `approval`), a relay chunk (`token`), or the handshake (`ready`)                                | As the socket                                                                                       |
| Token preview       | `agents` (frame), composition (relay) | Not stored anywhere                                                                                         | Streamed while a turn's model writes. Replaced by the settled reply, or dropped when the root settles without one                        | As the socket. Never parsed, stored, or acted on                                                    |
| Feed cursor         | `agents`                              | Encoded from `item.seq`                                                                                     | `m<seq>.<tag>`: unchanged meaning, now tagged                                                                                            | Opaque to clients                                                                                   |
| History cursor      | `agents`                              | Encoded from `item.n`                                                                                       | `h<n>.<tag>`: new                                                                                                                        | Opaque to clients                                                                                   |
| Streaming operation | `integrations`                        | Its manifest (`streams`)                                                                                    | Declared once, in code                                                                                                                   | Any caller of the operation; partials only with `onPartial`                                         |
| `live` meter point  | composition                           | Analytics Engine `address_meters`                                                                           | One per upgrade, written by the route                                                                                                    | Sam, through the SQL API                                                                            |

Coordination: unchanged. The home is single-threaded. A write commits inside `transactionSync`,
then appends its changed values to an in-memory publish queue. The entry point that ran it then
sends the queue and empties it. `stream` and `dropViewer` read only memory. No receipt is written
for anything in this stage: frames, sockets, and previews are not events the trail records.

Scale rule 1 and the scan guard: every home read this stage adds (`latest`, the strict `messages`
check, `opening`, the upgrade's catch-up) reads a number of rows that does not grow with history,
reuses a statement the guard already measures, and is added to the guard's inventory
(`src/lib/composition/scan-guard.test.ts`, `homeOps`) in all three measured histories. See
"Rows per statement".

## Receipts

None new. A socket opening or closing, a token, and a history read are not receipts. The
membership removal that closes sockets already has Better Auth's own record. The meters count
sockets (`live` stream), not receipts.

## Shapes

### Rules (`agents/domain/live.ts`)

```ts
export const liveRules = {
	/** A socket's grant: the viewer reconnects (and is checked again) at least this often. */
	leaseMs: 15 * 60 * 1000,
	socketsPerHome: 100,
	socketsPerViewer: 5,
	/** Feed changes sent inline after `ready`; more means `catchUp: false`. */
	catchUpMax: 50,
	/** The relay's pacing and its budget per turn, across fallback attempts. */
	streamFlushMs: 250,
	streamCallsPerTurn: 16,
	tokenTextMax: 2_048,
	/** History page sizes. */
	historyDefault: 50,
	historyMax: 100
} as const;

export const liveCloseCodes = {
	leaseEnded: 4001, // reconnect at once
	replaced: 4002, // the viewer opened a newer socket
	badRequest: 4400, // invalid_cursor, receive_only
	unauthenticated: 4401, // sign in; do not reconnect
	notAMember: 4403, // do not reconnect
	notFound: 4404, // do not reconnect
	tooMany: 4429 // reconnect with backoff
} as const;
```

### Frames (wire, JSON text, one object per WebSocket message)

```ts
export type LiveFrame =
	| {
			readonly type: 'ready';
			/** The feed's head now. Frames that follow continue from here. */
			readonly cursor: string;
			/** When this socket's lease ends (ISO). */
			readonly lease: string;
			/** False: more than `catchUpMax` changed since `after`; reload from GET /messages/latest. */
			readonly catchUp: boolean;
	  }
	| {
			/** A chat message stored or changed: the full `Message` (stage 7's, with `answering`). */
			readonly type: 'message';
			readonly message: Message;
			readonly cursor: string;
	  }
	| {
			/** A preview of the agent's reply to `causeId`, still being written. */
			readonly type: 'token';
			/** The turn root's id: a chat message, or a mail or delivery that is not in the feed. */
			readonly causeId: string;
			/**
			 * What the reply will carry as `Message.answering`: null for a chat root, else the mail's
			 * subject or the hook's `givenTo`. On every token frame, so a client that joins mid-turn
			 * can head the preview ("Answering your email …") before the reply exists.
			 */
			readonly answering: MessageAnswering | null;
			/** 1-based; a higher attempt replaces the preview. */
			readonly attempt: number;
			/** 0-based, per attempt. */
			readonly seq: number;
			readonly text: string;
	  }
	| {
			/** An approval created or changed: the item shape of GET /api/agents/<id>/approvals. */
			readonly type: 'approval';
			readonly approval: ApprovalView;
	  }
	| {
			/** Sent just before the server closes the socket with a 4xxx code. */
			readonly type: 'closing';
			readonly error: { readonly code: LiveCloseReason; readonly message: string };
	  };

export type LiveCloseReason =
	| 'lease_ended'
	| 'replaced'
	| 'invalid_cursor'
	| 'receive_only'
	| 'unauthenticated'
	| 'not_a_member'
	| 'not_found'
	| 'too_many';
```

**Differences from Q4** (`docs/neon/questions.md`):

- `token` is keyed by `causeId` and carries an `attempt` (plan, decision 4), and `answering` (the
  preview's header; stage 7's `MessageAnswering`, already on every wire `Message`).
- `approval` is new. It is Neon §4.2 item 3, and stage 6's "polled, not pushed". Its
  `action.initiator` is `user:<id>`, `person:<email>`, or `hook:<hookId>` (stage 7); the client
  labels all three as the approvals list does (plan, decision 18).
- Q4's `error` frame is named `closing`, and is always followed by a close with the matching code.
- `notification` stays reserved and unbuilt.

Clients ignore unknown types, as Q4 says.

A `message` frame's `message.cursor` and the frame's `cursor` are the same feed cursor. Frames
arrive in feed order, so a client keeps the cursor of the last `message` frame it received (or
`ready.cursor` if none came after it) and reconnects with it.

### Cursors (`agents/adapters/cloudflare/inbox-schema.ts`)

```ts
/** The last 8 characters of the agent id: not a secret, only "this agent's". */
export function cursorTag(agentId: AgentId): string;

export const encodeSeq = (seq: number, tag: string) => encode(`m${seq}.${tag}`);
export const encodeHistory = (n: number, tag: string) => encode(`h${n}.${tag}`);

/** Strict, for chat cursors. Null input is "none"; anything else that fails is `invalid`. */
export function readFeedCursor(
	cursor: string | null,
	tag: string
): { ok: true; seq: number | null; tagged: boolean } | { ok: false };
export function readHistoryCursor(
	cursor: string | null,
	tag: string
): { ok: true; n: number | null } | { ok: false };
// The inbox's `i<n>` keeps the lenient `decodeArrival` (plan, decision 8).
```

`toMessage(row, agentId)` encodes `cursor` with the tag. A pre-stage-8 untagged `m<seq>` reads
`{ ok: true, seq, tagged: false }`, and the home accepts it only when `seq` is not ahead of the
head.

### Errors

```ts
// agents/domain/errors.ts
export class InvalidCursorError extends AgentsError {
	// code 'invalid_cursor', status 400,
	// message "That cursor did not come from this conversation. Start again from the latest messages."
}
```

Across RPC the home answers the value `'invalid_cursor'`, and `agent-homes.ts` throws
`InvalidCursorError`, as it does for `conflict`.

### Home RPCs

Owner calls, on `AgentHome`, through `AgentHomes` with a `HomeKey`:

```ts
/** The change feed after `after`. Now strict about the cursor. */
messages(organizationId, after: string | null, limit: number):
	Page<Message> | 'invalid_cursor' | HomeRefusal;

/** The newest chat messages by arrival, a page at a time, with the feed's head. */
latest(organizationId, before: string | null, limit: number):
	{ items: Message[]; older: string | null; head: string } | 'invalid_cursor' | HomeRefusal;

/** Every first read of the agent page, in one event. The same for every member. */
opening(organizationId): AgentOpening | HomeRefusal;
```

```ts
// agents/ports/agent-homes.ts
export interface AgentOpening {
	readonly profile: AgentProfile;
	readonly chat: { items: readonly Message[]; older: string | null; head: string }; // latest 50
	readonly approvals: Page<ApprovalView>; // pending, newest first, first page
	readonly inbox: Page<InboxEntry>; // newest 25, unfiltered
	readonly addresses: Page<IssuedAddress>; // first page
	readonly hooks: Page<ListedHook>; // stage 7 as built: first page, newest first, revoked and `legacy` included
	readonly trail: Page<Receipt>; // newest page
}
```

Each slice is the page its own API route answers, `next` included, so a section pages on from it
with the route it already uses.

- **No `canManage`.** Every member sees every slice, as on stage 7's page (stage 7 E2E "Members
  see, admins change"). The page still computes `canManage` itself (`mayChangeAgents`), to show or
  hide the controls.
- **`hooks` is `Page<ListedHook>` for every member.** `ListedHook` (`ports/agent-homes.ts`) is
  `IssuedHook` plus `turnsToday` and `lastDeliveryAt`, and has no secret. The page maps it through
  `hookView` for the URL, as today.
- **No `legacyHook`.** `LegacyHook` carries the legacy `secret` and never leaves the home through
  `opening`, a frame, or any type the page loads. The legacy hook is already in `hooks` as id
  `legacy`, and an admin's "Show secret" still reads `GET /api/agents/<id>/hook` on demand (stage 7,
  `agent: manage`).
- **The inbox slice is the unfiltered newest page,** so it is never the scan fixes' "empty with a
  cursor" page. Filtered and searched pages stay the inbox section's own API calls, which keep
  "Nothing matches among the newest items" and its Older button.

The upgrade, on `AgentHome`:

```ts
/**
 * The only `fetch` the home answers: a WebSocket upgrade from the app's `live` route, which has
 * already checked the session and the member row. The viewer arrives in a header the route sets
 * (`x-live-viewer`, JSON); a request without it is 400. The binding is reachable only from this
 * account's Workers, so the header is trusted as the route's word.
 */
fetch(request: Request): Promise<Response>;
// 101 with the socket accepted, or 404 'not_found' / 409 'unowned' / 400 'invalid_cursor' /
// 429 'too_many' as JSON, which the route turns into an accepted-and-closed socket with the code.

export interface LiveViewer {
	readonly organizationId: string;
	readonly viewer: `user:${string}`;
	/** Epoch ms: min(now + leaseMs, the session's expiry). */
	readonly until: number;
	readonly after: string | null;
}

export interface LiveAttachment {
	readonly v: 1;
	readonly viewer: `user:${string}`;
	readonly organizationId: string;
	readonly until: number;
}
```

`AgentHomes.live(key, viewer: Omit<LiveViewer, 'organizationId'>, request: Request): Promise<Response>`
builds the request to the stub (`https://agent-home/live`, the client's `Upgrade` headers, and
`x-live-viewer`), adopts an `unowned` home once as `owned()` does, and re-wraps a `101` as
`new Response(null, { status: 101, webSocket })` so SvelteKit may add headers.

Internal calls, on `AgentHome`, by agent id:

```ts
/** One batch of a reply being written. Runs no SQL. */
stream(chunk: StreamChunk): { watching: number };

/** Closes every socket of a viewer who is no longer a member. Runs no SQL. */
dropViewer(viewer: `user:${string}`): { closed: number };

// Hibernation handlers:
webSocketMessage(ws, message): void; // anything but 'ping' (answered by auto-response) → 4400 receive_only
webSocketClose(ws, code, reason): void; // nothing to clean up: no row, no map keyed by socket
webSocketError(ws, error): void; // logged
```

```ts
// agents/ports/turn-homes.ts
export interface StreamChunk {
	readonly causeId: string; // the turn root's id
	readonly answering: MessageAnswering | null; // from TurnContext.answering, unchanged
	readonly attempt: number;
	readonly seq: number;
	readonly text: string; // ≤ liveRules.tokenTextMax
}

export interface TurnHomes {
	…stage 7 (turnContext, actionContext, propose, complete, settle);
	stream(agentId: string, chunk: StreamChunk): Promise<{ watching: number }>;
}
```

```ts
// agents/domain/turn.ts (where TurnContext lives as built)
export interface TurnContext {
	readonly agent: TurnAgent; // stage 7
	readonly message: {
		readonly id: string;
		/** `user:<id>`, `person:<email>`, or `hook:<hookId>`. */
		readonly author: string;
		readonly receiptId: string;
		readonly trust: Trust;
		readonly channel: TurnChannel; // 'chat' | 'email' | 'webhook'
		/** New: the root's `received_at`, for `firstTokenMs`. Already on the row the home read. */
		readonly receivedAt: Date;
	};
	readonly initiator: Initiator; // member, address (`person:`), or hook (with `revoked`)
	readonly parts: readonly TurnPart[];
	readonly tainted: boolean;
	readonly action: Action | null;
	readonly meter: HomeMeter;
	/** New: what the reply will carry as `answering` (`answeringOf(root)`); null for chat. */
	readonly answering: MessageAnswering | null;
	/** New: the home had an open socket when the context was read. In memory; no row. */
	readonly live: boolean;
}
```

`AgentStore.turnContext` fills `receivedAt` from the root row it already reads (`turnRoot`), and
`answering` with the same `answeringOf` that `insertReply` uses: the mail's subject from that row,
or the hook's `givenTo` from the hook row `initiatorFor` already reads (read it once and use it for
both). **0 rows written, 0 rows read more** (`turnContext (webhook)` stays 4 in the guard).
`AgentHome.turnContext` adds `live: this.ctx.getWebSockets().length > 0` to the store's answer.
`AgentStore` knows nothing of sockets.

### Publish after commit (`AgentStore`, `AgentHome`)

```ts
// agent-store.ts
export interface Published {
	readonly messages: readonly Message[]; // in feed order
	readonly approvals: readonly ApprovalView[];
}
/** What committed since the last call, oldest first; empties the queue. */
takePublished(): Published;
```

**The rule: a write publishes each item row it gave a new `seq`, and each approval it created or
changed. Nothing else.** The store decides from the rows it wrote (it holds `row.channel` and the
new `seq`), never from the returned value: `Settled.message` for an arrival root is that arrival as
a `Message`, and `Message` has no `channel`. An arrival root never has a `seq`, so it is never
published; the reply to it always has one (`markSettled`'s `replySeq`), so it always is. The values
are built from rows already in hand inside the transaction (`toMessage`, `toApproval` and the
action row), with no extra read beyond one point read of the approval's view by id.

The writes that append to the queue, after their `transactionSync` returns:

| Write                                                           | Appends                                                                                                                         |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `post` (new message only; a retry appends nothing)              | the message                                                                                                                     |
| `markThinking`, chat root (when it moved the row)               | the message                                                                                                                     |
| `settle` answered                                               | the root (if chat) at its new status, then the reply                                                                            |
| `settle` refused or failed, chat root                           | the root at its new status (no reply, as built)                                                                                 |
| `settle` refused or failed, arrival root                        | the reply (the reason, `self`, `answering` set, caused by the refusal receipt)                                                  |
| `propose` → `awaiting_approval`                                 | the root (if chat) and the reply ("needs an admin…"), then the approval                                                         |
| `propose` → refused at the gate (`outside_scope`, …), chat root | the root at `refused`                                                                                                           |
| `propose` → refused at the gate, arrival root                   | the reply (the reason, caused by the refusal receipt)                                                                           |
| `complete`                                                      | the root (if chat and not already settled), then the reply; and the action's approval, if it has one (its `destination` is set) |
| `resolveApproval`                                               | the approval                                                                                                                    |
| `propose` → `ready`; any retry that finds its work already done | nothing                                                                                                                         |

**Writes that publish nothing** (they give no row a `seq` and change no approval): `admit`,
`arrive` (with `via` and its admission re-check), `receiveHook`, `issueHook`, `revokeHook`,
`issueAddress`, `revokeAddress`, `amend`, `birth`, `markThinking` on an arrival root (1 row, no
`seq`), the alarm's arrival pass (`handOnArrivals`, which since the scan fixes also moves the
arrival watermark past chat rows without writing them), and the outbox deletes. A write added later
(R1's `recordExtraction`, read pointers) publishes nothing by the same rule, with no change here.

`AgentHome` ends every entry point that can write (each RPC above, and `alarm()`) with
`publish()`. It takes the queue and sends each value as a frame to every socket whose attachment's
`until` is in the future. It closes `4001` any socket whose lease has passed. An empty socket set
still empties the queue, so the queue never grows.

### The relay (`composition/live-relay.ts`)

```ts
export interface LiveRelay {
	/** For `think({ onText })`. Never throws, never awaits. */
	onText(delta: string, attempt: number): void;
	/** Waits for an in-flight call, so the turn's meter counts it. Sends nothing more. */
	close(): Promise<{ calls: number; firstAt: number | null }>;
}

export function createLiveRelay(input: {
	homes: Pick<TurnHomes, 'stream'>;
	agentId: string;
	causeId: string;
	/** `TurnContext.answering`, copied onto every chunk. */
	answering: MessageAnswering | null;
	now: () => number;
}): LiveRelay;
```

Rules: one `sayStream()` per attempt; a new attempt resets `seq` and the lexer. Text is buffered, and
sent when no call is in flight and `streamFlushMs` has passed since the last one. It stops for good
when the budget is spent, a call throws (logged once), or `watching` comes back 0. The consumer makes
one only when `context.live` is true, and calls `close()` before `settle` or `propose`.

The relay is per **turn**, not per thought: the 16-call budget and the frame's `attempt` belong to
the turn root (`causeId`). In stage 8 a turn has one thought, so the frame's `attempt` is `think()`'s.
Recall's R2 makes a turn a bounded loop of thoughts; it will pass one relay to each step and number
attempts across them. Stage 8 builds nothing for that, and keeps `attempt` meaning "a higher one
replaces the preview" so R2 needs no wire change.

```ts
// agents/domain/say-stream.ts
/** Feeds a JSON answer as it arrives; yields only the decoded `say` text. */
export function sayStream(): { push(delta: string): string; readonly mode: 'json' | 'text' | null };
```

`mode` is decided by the first non-space character: `{` means JSON, so track depth and strings,
and emit the top-level `say` value with escapes decoded. Anything else means `text`, and everything
is passed through, as `parseAnswer` treats a non-JSON answer. Output is capped at `parseAnswer`'s
`cut` length.

### Integrations: a streaming operation

```ts
// integrations/domain/integration-operation.ts
export interface IntegrationOperation {
	…;
	/** The one string field of `output` this operation can stream. Absent: it never streams. */
	readonly streams?: string;
}

// integrations/ports/integration-provider.ts
export type IntegrationExecutionContext = {
	…;
	/** Present only for an operation with `streams`, when the caller asked. Provisional text. */
	onPartial?: (delta: string) => void;
};

// integrations/application/execute-operation.ts
export type ExecuteOperationInput = {
	…;
	/** Provisional deltas of the `streams` field. Discard them unless the result is ok. */
	onPartial?: (delta: string) => void;
};
```

The executor's steps for a streaming call (everything else unchanged):

1. If `operation.streams` and `request.onPartial` are both set, give the handler an `onPartial` that
   appends each delta to a local buffer, then calls the caller's.
2. Validate the returned output against `operation.output`, as today.
3. If anything was streamed and `output[streams] !== buffer`, fail `provider-error` "The stream did
   not match the result."

`executeSealed` passes `onPartial` through. `chatConverse` declares `streams: 'text'`. The OpenRouter
handler, when given `onPartial`:

- sends `stream: true` with `usage: { include: true }`;
- reads the SSE body line by line: ignores comment lines (`:`), parses `data:` JSON, takes
  `choices[0].delta.content`, and takes `usage` from the final chunk;
- maps an `error` object in a chunk to the same failures as an HTTP error;
- stops at `data: [DONE]`;
- returns the same `{ text, model, usage }` as the unstreamed path.

Through AI Gateway it is the same request. With Guardrails on, the gateway answers unstreamed, and
the handler sees one JSON body. It must accept that too, calling `onPartial` once with the whole
text.

### Thinking

```ts
export interface ThinkInput {
	…;
	/** Streams the answer as it arrives. `attempt` counts models tried in this thought, from 1. */
	readonly onText?: (delta: string, attempt: number) => void;
}
// think(): passes `onText: input.onText && ((delta) => input.onText!(delta, attempts))` to the
// gateway. ModelRequest.onText keeps its one-argument shape.

// thinking/adapters/openrouter/model-gateway.ts
// converse({ …, onPartial: request.onText }) and the stale comment goes. `request.onText` is no
// longer called a second time with the whole text.

// thinking/adapters/in-memory/model-gateway.ts
export interface FakeGatewayOptions {
	…;
	/** Delay between words passed to onText. 0 (default): no delay. */
	readonly paceMs?: number;
}
```

### Meters (`composition/meters.ts`)

```ts
export interface InteractionPoint {
	…stage 9's fields, with stage 7's `channel: MeterChannel` ('chat' | 'email' | 'webhook') kept;
	/** `stream` calls this turn made (0 when nobody watched). Counted as home requests. */
	readonly liveCalls: number;
	/**
	 * From `TurnContext.message.receivedAt` (the home's stamp when the root was stored) to the
	 * consumer's first `stream` call; null if none. Both are Cloudflare wall-clock times.
	 */
	readonly firstTokenMs: number | null;
}

export interface LivePoint {
	readonly agentId: string;
	readonly outcome:
		| 'opened' | 'refused_session' | 'refused_member' | 'refused_agent'
		| 'refused_cursor' | 'refused_too_many';
	/** The close code that ended the client's previous socket, as it reports it; null on a first open. */
	readonly resumeCode: number | null;
	/** How long the client was without a socket, as it reports it (capped at one day). */
	readonly gapMs: number | null;
	/** `message` frames sent inline after `ready`. */
	readonly catchUp: number;
}
// stream 'live': index1 agent id; blob1 'live'; blob2 outcome; doubles: resumeCode, gapMs, catchUp.
```

No point carries a viewer id, a body, or a token. When `liveCalls` joins `estimatePlatformCost`, it
stays on the `interaction` point beside `channel`, so live cost splits by channel. `security`'s
stage 7 gates (`blocked_outside_scope`, `arrival_refused`, `hook_cap`, `second_path`,
`trust_not_upgraded`) are unchanged.

### Wire

`GET /api/agents/<id>/live?after=<feed cursor>&resume=<close code>&gap=<ms>` (WebSocket upgrade, any
member):

| Outcome                                 | How                                                       |
| --------------------------------------- | --------------------------------------------------------- |
| Accepted                                | `101`; first frame `ready`                                |
| Not a WebSocket request                 | `426 upgrade_required` (plain HTTP)                       |
| No session                              | accepted, `closing { unauthenticated }`, close `4401`     |
| No active organisation, or not a member | accepted, `closing { not_a_member }`, close `4403`        |
| No such agent here                      | accepted, `closing { not_found }`, close `4404`           |
| Bad `after`                             | accepted, `closing { invalid_cursor }`, close `4400`      |
| Home full                               | accepted, `closing { too_many }`, close `4429`            |
| Home unreachable                        | `503 home_unavailable` (plain HTTP); the client backs off |

The refusals are accepted and closed by the route itself, with a `WebSocketPair` it never hands to
the home, so a browser can read the code (Q4).

`GET /api/agents/<id>/messages/latest?before=<history cursor>&limit=` (any member):

```jsonc
{
	"items": [/* Message, oldest first */],
	"older": "aDEyMy4zazl…", // the `before` for the page above; null at the start
	"head": "bTQ1Ni4zazl…" // the feed cursor now: continue live, or with ?after=
}
```

Only `before` and `limit` are accepted (`400 invalid_request` otherwise). A bad `before` is
`400 invalid_cursor`.

`GET /api/agents/<id>/messages?after=&limit=`: unchanged, except that a bad `after` is
`400 invalid_cursor`. No `after` still starts from the beginning.

Every wire `Message`, in a frame or a page, carries stage 7's `answering` (null for chat). Client
fixtures in stage 8's tests include it.

## Queries

Each new read is bounded by a `LIMIT` on an index walk or a point read, and reuses a statement the
scan guard already measures (`scan-budget.md`, "Statement inventory"), so no new statement shape
enters the inventory; the guard gains **operations**, listed under "Rows per statement".

### `latest`

```sql
-- page: the statement turnParts uses since scan fix 1 (agent-store.ts, item_locale_idx (locale, n))
SELECT {itemColumns} FROM item
WHERE locale = :chatLocale AND channel = 'chat' AND n < :before
ORDER BY n DESC LIMIT :limit + 1;
-- head, in the same call: nextSeq's read of the end of item_chat_seq_idx, minus one
SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM item WHERE channel = 'chat';
-- a history cursor's check: the inbox's read of the rowid's end
SELECT COALESCE(MAX(n), 0) + 1 AS top FROM item;
```

`:chatLocale` is `chatLocale` (`'chat:owner'`). Every chat item has it, including stage 7's replies
to mail and webhooks; arrivals have their thread's locale, so a mailbox full of mail is never walked
(the guard's "mailbox" history proves it). `:before` is `Number.MAX_SAFE_INTEGER` with no cursor. A
history cursor whose `n` is not below `top` is `invalid_cursor`. Rows read: `limit + 1` + 2, at every
size.

### `messages` (strict)

```text
read = readFeedCursor(after, tag)
if !read.ok                                   → 'invalid_cursor'
head = nextSeq() - 1                          -- one read of the index's end
if read.seq !== null and read.seq > head      → 'invalid_cursor'
… then stage 9's range read of item_chat_seq_idx, unchanged
```

### `opening`

`AgentStore.opening(now)`, one synchronous call, so the scan guard measures it as one operation, in
this order: `profile`, `latest(null, 50)`, `approvals('pending', null, 50)`, `inbox({ limit: 25 })`
(unfiltered), `addresses(null, 50)`, `hooks(null, 50, now)`, and `trail(null, 50)`. Each is an
existing read, unchanged and already bounded in the guard. No `legacyHook()`.

The largest slice is `hooks`: each listed hook reads up to its daily cap of its own items for
`turnsToday` (`hookRules`, at most 100) and one more for `lastDeliveryAt`. That grows with hooks an
admin issued (a tiny table, keyset-paged), not with history.

A cold home pays its wake first, as stage 7's `profile` call does today: scan-budget offender 3 (a
day of items on a busy agent), which stays by Sam's decision. `opening` adds nothing to it.

### The upgrade's catch-up

The same statements as `messages` from a cursor: `nextSeq` for the head, then
`… WHERE channel = 'chat' AND seq > ? ORDER BY seq LIMIT catchUpMax + 1`. At most 52 rows read.

**Far behind is not paged forward.** With more than `catchUpMax` changes since `after`, `ready`
says `catchUp: false` and the client reloads from `latest` (the newest 50 and its `head`), then
reconnects with `after=head`. Older messages come from "Load earlier messages". Paging
`GET /messages?after=` forward from an old cursor would read everything since it, which grows with
how long the viewer was away (scale rule 1).

### The upgrade (`AgentHome.fetch`)

```text
viewer = JSON(x-live-viewer)                                 -- 400 if absent or malformed
refusal(viewer.organizationId)                               -- 404 / 409 as JSON
read = readFeedCursor(viewer.after, tag)                     -- 400 invalid_cursor
sockets = ctx.getWebSockets()
if sockets.length ≥ socketsPerHome                           -- 429 too_many
mine = ctx.getWebSockets('viewer:' + id); while mine.length ≥ socketsPerViewer: close oldest 4002
[client, server] = new WebSocketPair()
ctx.acceptWebSocket(server, ['viewer:' + id])
server.serializeAttachment({ v: 1, viewer, organizationId, until })
head = nextSeq() - 1
changes = read.seq === null ? [] : SELECT … WHERE channel = 'chat' AND seq > read.seq ORDER BY seq LIMIT catchUpMax + 1
send ready { cursor: head, lease: until, catchUp: changes.length ≤ catchUpMax }
if catchUp: send each change as `message`
return 101 { webSocket: client }
```

The oldest of a viewer's sockets is the one with the smallest `until`, because each lease is set
when its socket opens.

## Rows per statement

None written. Every new path is a read or a socket operation. Rows read are the expected values at
the scan guard's histories (`scan-budget.md`, "Operations"), the same at 1k and 100k:

| Statement or operation                          | Rows written | Rows read                                                                                                                                           |
| ----------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `latest`, page of 50                            | 0            | 53 (fewer when the conversation is shorter)                                                                                                         |
| `messages` strict check                         | 0            | +1 (the head)                                                                                                                                       |
| `opening`                                       | 0            | about 155 in the mixed history: profile 1, latest 53, approvals 2, inbox 22, addresses 2, hooks 24, trail 51. More hooks raise only the hooks slice |
| Upgrade and catch-up                            | 0            | at most 52                                                                                                                                          |
| `turnContext` with `receivedAt` and `answering` | 0            | unchanged (12 chat, 11 owner mail, 4 webhook)                                                                                                       |
| `publish` for an approval                       | 0            | +1 or 2 (the approval's view by id) on the write that made it                                                                                       |
| `stream`, `dropViewer`, `publish`, `webSocket*` | 0            | 0                                                                                                                                                   |

A turn's statements are stage 7's, unchanged.

**Scan guard operations added** (A adds each to `homeOps`, test-first, in the mixed, mission, and
mailbox histories; `bounded` must hold at 1k against 10k and against 100k with `SCAN_GUARD=full`):
`latest (first page)`, `latest (an older page)`, `messages (strict, from a cursor)`, `opening`, and
`live catch-up (from a cursor)`. The operations already measured (`turnContext`, `settle`,
`propose`, `complete`, `resolveApproval`) are rerun as they are and must stay bounded with the
publish values built. None may be a known offender or `capped`. `scan-budget.md`'s "Operations"
table gains their rows.

## Domain types

| Type                                                                                          | Source                                                                                                                              |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `LiveFrame`, `LiveCloseReason`, `liveRules`, `liveCloseCodes`, `LiveViewer`, `LiveAttachment` | `src/lib/modules/agents/domain/live.ts` (new)                                                                                       |
| `sayStream`                                                                                   | `src/lib/modules/agents/domain/say-stream.ts` (new)                                                                                 |
| `InvalidCursorError`                                                                          | `src/lib/modules/agents/domain/errors.ts`                                                                                           |
| `cursorTag`, `encodeSeq`, `encodeHistory`, `readFeedCursor`, `readHistoryCursor`              | `src/lib/modules/agents/adapters/cloudflare/inbox-schema.ts`                                                                        |
| `AgentOpening`, `AgentHomes.latest`, `.opening`, `.live`, `.dropViewer(agentId, viewer)`      | `src/lib/modules/agents/ports/agent-homes.ts` (beside stage 7's `ListedHook`; `LegacyHook` stays off every page type)               |
| `StreamChunk`, `TurnHomes.stream`                                                             | `src/lib/modules/agents/ports/turn-homes.ts`                                                                                        |
| `TurnContext.live`, `.answering`, `.message.receivedAt`                                       | `src/lib/modules/agents/domain/turn.ts`                                                                                             |
| `ApprovalView` (the `approval` frame), `MessageAnswering` (the `token` frame)                 | `src/lib/modules/agents/domain/approval.ts`, `domain/message.ts` (unchanged)                                                        |
| `Published`, `takePublished`, `opening`                                                       | `src/lib/modules/agents/adapters/cloudflare/agent-store.ts`                                                                         |
| Scan guard operations for the new reads                                                       | `src/lib/composition/scan-guard.test.ts` (`homeOps`)                                                                                |
| Socket handling: send, lease check, limits                                                    | `src/lib/modules/agents/adapters/cloudflare/live-sockets.ts` (new, relative imports only: `worker.js` imports the home directly)    |
| `IntegrationOperation.streams`, `onPartial`                                                   | `src/lib/modules/integrations/domain/integration-operation.ts`, `ports/integration-provider.ts`, `application/execute-operation.ts` |
| `ThinkInput.onText(delta, attempt)`, `FakeGatewayOptions.paceMs`                              | `src/lib/modules/thinking/application/think.ts`, `adapters/in-memory/model-gateway.ts`                                              |
| `LiveRelay`, `createLiveRelay`                                                                | `src/lib/composition/live-relay.ts` (new)                                                                                           |
| `closeLiveViewer`                                                                             | `src/lib/composition/live.ts` (new)                                                                                                 |
| `MembershipEvents` (`memberRemoved(organizationId, userId)`)                                  | `src/lib/modules/auth/ports/membership-events.ts` (new); passed to `createAuth` by `hooks.server.ts` from composition               |
| `InteractionPoint.liveCalls`, `.firstTokenMs`, `LivePoint`                                    | `src/lib/composition/meters.ts`                                                                                                     |

## Data-migration safety

### There is no migration

No table, column, or index is added to any object or to D1. Cursors change shape on the wire only.
The home stays at version 10. Recall's R1 comes next and takes home migration 11; stage 8 adds no
migration that could collide with it.

### Cursors across the deploy

A client holding a pre-stage-8 `m<seq>` keeps working while that `seq` is not ahead of the head:
it is read as untagged and accepted. A tampered or foreign one, which used to replay from the start,
is now `400`. The Expo client's documented recovery is the latest read (`expo-client.md`).

### Sockets across a deploy (today, before stage 10)

The home ships in the app's Worker, so every app deploy updates `AgentHome`'s code. With the
platform's default deferred strategy:

- A home that is idle and hibernated keeps its sockets. It wakes on new code at the next event, and
  rebuilds everything from storage and from each socket's attachment.
- A home mid-turn (a `stream` call every 250 ms, an alarm) keeps the old code until it can hibernate,
  up to 300 s. Turns take seconds, so it normally hibernates first.
- A home still active at 300 s is reset, and its sockets close abnormally (the client sees `1006`).
  The client reconnects with backoff and catches up from its cursor. A token preview in flight is
  lost, and the settled message arrives as usual.

**The attachment is a contract between deploys.** `LiveAttachment.v` is 1. New code must read every
version still attached to an open socket, for at least one lease (15 minutes) after the deploy that
replaces it.

### What stage 10 must preserve

When `AgentHome` moves to `workers/runtime` and the app binds it by `script_name`:

1. Sockets are accepted only by `AgentHome` with `ctx.acceptWebSocket` (hibernatable), never by
   `accept()` in a Worker. The app's route only checks and forwards the upgrade, then holds nothing.
2. The upgrade still reaches the home through `stub.fetch` with `x-live-viewer`, across the script
   boundary. Only the app's route may set that header: the runtime Worker exposes no public `fetch`
   that forwards to the home.
3. `stream`, `dropViewer`, and `TurnContext.live` move with the consumer and the home into the
   runtime. Their shapes do not change.
4. The wire does not change: frames, close codes, cursors, the lease, and `?resume=&gap=`.
5. `LiveAttachment` stays readable (above).
6. The home stays hibernation-eligible: no timers, no held RPC sessions, no outgoing sockets.
7. The `live` meter stream keeps `resumeCode` and `gapMs`, which are how stage 10 proves deploys of
   the app no longer touch sockets.

### Rolling back to stage 7 code

- **Open sockets.** Stage 7's `AgentHome` has no `fetch`, no `webSocket*` handlers, and no
  auto-response. After a rollback, sockets accepted by stage 8 code would deliver to handlers that do
  not exist. The rollback is a code update, so a reset (or hibernation and wake) closes them, and the
  stage 7 client polls. Clients on stage 8's page reconnect, get a 404 from a route that no longer
  exists, back off, and poll.
- **Cursors.** Stage 7 decodes `m<seq>.<tag>` leniently. The regular expression does not match, so it
  reads as "from the start": a full replay, once, for a client holding a stage 8 cursor. That is
  stage 7's behaviour and harmless.
- **No data to undo.** Nothing was written.

Rolling back is safe, and like any deploy it needs Sam's OK.

### Unborn objects

Rule 11 holds. An upgrade to an agent that was never born answers 404 (`refusal` checks `born`
first) and accepts no socket. `stream` and `dropViewer` on an unborn home find no sockets and write
nothing.
