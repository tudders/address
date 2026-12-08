# Agents — stage 1 model diff

Global model: [`docs/project/model.md`](../../../../docs/project/model.md) — entries **Agent**,
**Agent listing**, **Receipt**, and the storage posture, updated by this stage.

## Entities

| Entity        | Owner    | Store                                    | Lifecycle in this stage | Access                      |
| ------------- | -------- | ---------------------------------------- | ----------------------- | --------------------------- |
| Agent listing | `agents` | D1 `agent_listing`                       | Created at birth        | Organisation members        |
| Agent home    | `agents` | Durable Object `AgentHome`, own SQLite   | Opened at birth         | Through the owning org only |
| Receipt       | `agents` | Agent home SQLite `receipt`, append-only | Written per operation   | Through the agent's home    |

Relationships: an organisation has 0..* agent listings; each listing has exactly one home
(`idFromName(agentId)`); a home has 1..* receipts. A receipt may name a cause receipt in the same
home (chain fields exist; this stage writes only root receipts).

Coordination: the handle is claimed by a unique-index insert in D1 (the insert is the check). The
home is single-threaded, so receipts are ordered without locks. There is no cross-store
transaction: a failed home birth releases the claimed handle.

Deletion: none in this stage. Retiring an agent is a later lifecycle stage; handles are never
reused.

## Domain types

| Type                                                                                                       | Source                                     |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `Handle`, `AgentAddress`, `BirthRequest`, `AgentListing`, `AgentProfile`, `parseBirthRequest`, `addressOf` | `src/lib/modules/agents/domain/agent.ts`   |
| `Verb`, `verbs`, `WitnessType`, `Receipt`, `ReceiptDraft`, `chainReceipt`, `maxCauseDepth`                 | `src/lib/modules/agents/domain/receipt.ts` |
| `AgentsError`, `HandleTakenError`, `InvalidBirthError`                                                     | `src/lib/modules/agents/domain/errors.ts`  |
