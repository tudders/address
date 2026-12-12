# Agents — stage 4 model diff

Global model: [`docs/project/model.md`](../../../../docs/project/model.md). Agent gains an **owner**
(organisation), **born by**, and **jurisdiction**, held by its home.

## Entities

| Entity                   | Owner    | Store                                                                      | Lifecycle in this stage                                              | Access                   |
| ------------------------ | -------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------ |
| Agent (profile)          | `agents` | Agent home SQLite `profile` + `organization_id`, `born_by`, `jurisdiction` | Written at birth; owner filled once by adoption; never changed after | Owning organisation only |
| Agent listing            | `agents` | D1 `agent_listing` + `jurisdiction`                                        | As before; jurisdiction written at birth                             | Directory reads          |
| Mail route               | `agents` | KV `MAIL_ROUTES` + `jurisdiction`                                          | Written once per issued address                                      | Inbound mail             |
| Organisation's addresses | `auth`   | KV `AUTH_KV` `org-emails:<organisationId>`                                 | Rewritten on membership change; filled from D1 on a miss             | The email trust rule     |

Receipts: birth is unchanged (`create` on `agent:<id>`, then `grant` for the owner's address).
Adoption writes `grant` on `agent:<id>/owner` by `platform:directory`, content hash of
`{ organizationId, bornBy, jurisdiction }`.

Coordination: the home is single-threaded; the owner check and the operation it guards run in the
same call, so no request sees an owner change halfway.

## Domain types

| Type                                                      | Source                                            |
| --------------------------------------------------------- | ------------------------------------------------- |
| `agentRules.perOrganisation`, `Jurisdiction`, `HomeOwner` | `src/lib/modules/agents/domain/agent.ts`          |
| `AgentLimitError`                                         | `src/lib/modules/agents/domain/errors.ts`         |
| `HomeKey`, `Admission`, `AgentHomes` (owner-scoped)       | `src/lib/modules/agents/ports/agent-homes.ts`     |
| `AgentDirectory.firstInOrganisation`                      | `src/lib/modules/agents/ports/agent-directory.ts` |
| `OwnerContacts.verifiedEmails(organizationId)`            | `src/lib/modules/agents/ports/arrivals.ts`        |
| `durableObject`                                           | `src/lib/platform/cloudflare/durable-objects.ts`  |
