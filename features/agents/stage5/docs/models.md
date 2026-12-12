# Agents — stage 5 model diff

Global model: [`docs/project/model.md`](../../../../docs/project/model.md). Agent gains a **key**
(the connection it thinks on), held by its ledger. Membership is read per address.

## Entities

| Entity                      | Owner                                          | Store                                                          | Lifecycle in this stage                                                               | Access                                  |
| --------------------------- | ---------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------- |
| Agent's thinking settings   | `thinking`                                     | Ledger SQLite `settings` (body + `connectionId`, `sealed_key`) | Written by an admin's save; sealed key replaced or removed by a rotate or revoke push | Owning organisation; changes by admins  |
| Sealed key                  | `integrations` (format), `thinking` (holds it) | Ledger `settings.sealed_key`                                   | Created on choosing; replaced on reconnect; removed on revoke                         | Opened only inside the Worker's gateway |
| Organisation member address | `auth`                                         | KV `AUTH_KV` `org-member:<organisationId>:<email>`             | `1` on add or accept; removed on leave; `0` cached a day for non-members              | Email trust rule                        |
| Agent permission            | `auth`                                         | `access-control.ts` statements                                 | Static                                                                                | Every agent admin endpoint              |

Receipts: none new. Settings changes are already versioned and attributed (`updated_by`).

Coordination: the ledger is single-threaded; the settings version check and the reservation are one
transaction, so a save and a reservation cannot interleave.

## Domain types

| Type                                                                               | Source                                            |
| ---------------------------------------------------------------------------------- | ------------------------------------------------- |
| `ThinkingSettings.connectionId`, `AgentKey`, `KeyChoice`                           | `src/lib/modules/thinking/domain/routing.ts`      |
| `ReservationRequest.settingsVersion`, `Reservation` (`stale`), `UsageLedger.rekey` | `src/lib/modules/thinking/ports/usage-ledger.ts`  |
| `ModelRequest.key`, `KeyCatalogue`                                                 | `src/lib/modules/thinking/ports/model-gateway.ts` |
| `SealedCredential`, `sealConnection`, `executeSealed`                              | `src/lib/modules/integrations/`                   |
| `OwnerContacts.isOwnerAddress`                                                     | `src/lib/modules/agents/ports/arrivals.ts`        |
| `MemberAddresses.isMember`                                                         | `src/lib/modules/auth/ports/member-addresses.ts`  |
| `ParsedEmail.fromCount`, `cloudflareAuthServId`                                    | `src/lib/modules/agents/domain/email.ts`          |
