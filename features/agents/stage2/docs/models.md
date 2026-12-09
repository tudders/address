# Agents — stage 2 model diff

Global model: [`docs/project/model.md`](../../../../docs/project/model.md), which gains the
**Message** entry in this stage.

## Entities

| Entity       | Owner    | Store                                       | Lifecycle in this stage                                         | Access                      |
| ------------ | -------- | ------------------------------------------- | --------------------------------------------------------------- | --------------------------- |
| Message      | `agents` | Agent home SQLite `message` (migration 3)   | Stored once; an owner's message's status changes; never deleted | Through the owning org only |
| Outbox: turn | `agents` | Agent home SQLite `outbox`, `kind = 'turn'` | Written with the message; deleted once handed to `Turns`        | Internal                    |

Relationships: a home has 0..* messages. A reply has `cause_id` pointing at the message it answers,
in the same home. Every message has exactly one `post` receipt (`receipt_id`). A reply's receipt is
caused by the receipt of the message it answers, at depth + 1.

Columns: `id`, `seq` (unique, the change-feed position, taken from one counter on every insert and
every status change), `author`, `client_id`, `body`, `content_hash` (sha256 of the body), `created_at`,
`cause_id`, `status`, `reason`, `receipt_id`. `UNIQUE (author, client_id)` is the retry key. An
agent's reply has a NULL client id, and SQLite treats NULLs as distinct, so replies never collide.

Coordination: the home is single-threaded, and the retry check, the inserts, and the outbox item are
one synchronous transaction. Hashing happens before it. Settling reads the message again inside its
transaction, so a settle that repeats changes nothing.

Receipts: send writes `post` (actor `user:<id>`, target `agent:<handle>/message/<id>`, depth 0). An
answer writes `post` (actor `agent:<handle>`, target the reply), caused by the owner's message. A
refusal or failure writes `post` with result `refused`/`failed`, targeting the owner's message. A
status change on its own writes no receipt: the reply's receipt already records it.

## Domain types

| Type                                                                                                                         | Source                                        |
| ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `Message`, `MessageStatus`, `MessageDraft`, `TurnOutcome`, `messageRules`, `parseMessageDraft`, `messageTarget`, `isSettled` | `src/lib/modules/agents/domain/message.ts`    |
| `InvalidMessageError`, `ClientIdConflictError`                                                                               | `src/lib/modules/agents/domain/errors.ts`     |
| `Turn`, `Turns` (the seam step 4 replaces)                                                                                   | `src/lib/modules/agents/ports/turns.ts`       |
| `HomePost`, `Posted`, `AgentHomes.post`, `AgentHomes.messages`                                                               | `src/lib/modules/agents/ports/agent-homes.ts` |
