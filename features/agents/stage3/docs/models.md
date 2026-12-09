# Agents — stage 3 model diff

Global model: [`docs/project/model.md`](../../../../docs/project/model.md), where **Item** replaces
**Message** and **Entity**, **Edge**, and **Hook secret** are added in this stage.

## Entities

| Entity      | Owner    | Store                                                        | Lifecycle in this stage                                    | Access                      |
| ----------- | -------- | ------------------------------------------------------------ | ---------------------------------------------------------- | --------------------------- |
| Item        | `agents` | Agent home SQLite `item` (migration 4)                       | Stored once; a chat turn's status changes; never deleted   | Through the owning org only |
| Edge        | `agents` | Agent home SQLite `edge` (+ item columns, `graph_edge` view) | Written with its item; never changed                       | Through the owning org only |
| Entity      | `agents` | Agent home SQLite `entity`                                   | Upserted on every arrival that names it (last seen, count) | Through the owning org only |
| Hook secret | `agents` | Agent home SQLite `secret` (`name = 'hook'`)                 | Made and replaced by the owner; each rotation is a receipt | Owner only; never in a page |
| File        | `agents` | R2 `FILES` at `agents/<agentId>/files/<sha256>`              | Written once per hash per agent; referenced by items       | Not served yet              |
| Message     | `agents` | (removed) moved into `item` by migration 4                   | Now a projection of chat items                             | —                           |

Relationships: a home has 0..* items. An item has one author entity and one locale entity, and 0..*
edges to other entities or message ids. A chat reply's `cause_id` is the item it answers. Every item
has exactly one `post` receipt.

Coordination: the home is single-threaded; the redelivery check, the receipt, the item, its edges,
and its entities are one synchronous transaction. Hashing, MIME parsing, R2 writes, signature
checks, and the owners lookup happen before it, outside the home.

Receipts: an arrival writes `post` (actor its author, target `agent:<handle>/inbox/<id>`; chat keeps
`agent:<handle>/message/<id>`), depth 0. A rotation writes `update` on `agent:<handle>/hook` with the
hash of the new secret.

## Domain types

| Type                                                                                                                    | Source                                            |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `Item`, `InboxEntry`, `ItemDraft`, `Channel`, `Trust`, `ArrivalEvidence`, `trustOf`, `Edge`, `Entity`, keys             | `src/lib/modules/agents/domain/item.ts`           |
| `parseEmail`, `threadRootOf`, `isSenderAuthenticated`, `handleAt`                                                       | `src/lib/modules/agents/domain/email.ts`          |
| `readHookDelivery`, `hookRules`                                                                                         | `src/lib/modules/agents/domain/hook.ts`           |
| `InvalidInboxQueryError`, `ItemNotFoundError`, `HookNotConfiguredError`, `InvalidSignatureError`, `InvalidArrivalError` | `src/lib/modules/agents/domain/errors.ts`         |
| `HomeArrival`, `Arrived`, `ItemView`, `HookSecret`, `AgentHomes.arrive/inbox/item/hookSecret/rotateHookSecret`          | `src/lib/modules/agents/ports/agent-homes.ts`     |
| `AttachmentStore`, `HookVerifier`, `OwnerContacts`                                                                      | `src/lib/modules/agents/ports/arrivals.ts`        |
| `Interpreter`, `InterpretBatch` (the interpret seam)                                                                    | `src/lib/modules/agents/ports/interpreter.ts`     |
| `TranscriptSegment` (voice ingestion)                                                                                   | `src/lib/modules/agents/ports/voice.ts`           |
| `AgentDirectory.findByHandle`                                                                                           | `src/lib/modules/agents/ports/agent-directory.ts` |
