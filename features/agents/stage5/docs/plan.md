# Agents — stage 5 plan

| Field     | Value                                                                                                                                                                                                                                                                                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Feature   | `agents`, with `thinking`, `integrations`, `auth`, and `places`                                                                                                                                                                                                                                                                                             |
| Stage     | `stage5`: safe to think                                                                                                                                                                                                                                                                                                                                     |
| Owner     | `agents` (`src/lib/modules/agents/`); `thinking` for the agent's key and the budget; `integrations` for sealed keys; `auth` for roles and owner addresses; `places` for rule 11 and paging                                                                                                                                                                  |
| Type      | Foundation slice: fixes before the first paid turn, plus one owner-facing choice (the agent's key)                                                                                                                                                                                                                                                          |
| Decisions | [ADR 0005](../../../../docs/architecture/decisions/0005-prompt-injection-defence.md), [ADR 0007](../../../../docs/architecture/decisions/0007-identity-is-an-id-addresses-are-issued-by-the-agent.md)                                                                                                                                                       |
| Reviews   | [Neon](../../../../docs/architecture/review-2026-12-10-neon-feedback.md) §2.1–2.2, §3; [Astra](../../../../docs/architecture/review-2026-12-12-astra.md) finding 1; [third opinion](../../../../docs/architecture/third-opinion-2026-12-10-global-scale.md) §4; [discovery note](../../../../docs/architecture/review-2026-12-12-astra-d1-and-discovery.md) |

## Outcome

An agent thinks on a key its owner chose for it, and a model call reads no D1. A budget the owner
lowers binds the next reservation, even for a thought already under way. Mail can only claim to be
from someone if the receiving server vouched for it. A plain member can talk to an agent but cannot
reconfigure it. The small rule and correctness gaps the reviews found are closed.

## Scope

1. **The agent's key (Sam, 2026-12-12: selection is per agent, and the ledger holds the sealed
   key).** An agent's thinking settings name the integrations connection it thinks on
   (`connectionId`, initially none). Choosing one stores a **sealed key** in the agent's
   `ThinkingLedger`: the connection's snapshot and its credential ciphertext, exactly as the vault
   holds it, still encrypted with `INTEGRATION_CREDENTIAL_KEY`. `reserve` returns the sealed key
   with the reservation, and the gateway opens it in the Worker. A model call makes no
   `listByOrganisation`, `findById`, or vault read. `think` no longer asks `connected()`, because the
   ledger knows whether the agent has a key. **Rotation and revocation:** reconnecting or revoking a
   connection pushes the new sealed key, or its removal, to every agent of that organisation. A
   ledger holding a different connection, or none, ignores the push and writes nothing.
2. **The budget binds at reservation.** `reserve` carries the settings version the thought routed
   with. Inside the ledger's transaction, a different stored version answers `stale`. `think` then
   re-reads the settings, re-routes, and tries again, at most twice before refusing
   `ledger_unavailable`. Changing the key changes the version, so a stale key is never used.
3. **Mail authentication.**
   - Only an `Authentication-Results` header from Cloudflare's own server (`mx.cloudflare.net`)
     counts.
   - A message with more than one `From` header, or more than one address in `From`, is
     unauthenticated.
   - An `accept: 'sender'` address admits only authenticated mail from that sender.
4. **Admission before work.**
   - The headers are parsed first.
   - The home's `admission` also answers whether this author already delivered this Message-ID.
   - A refused or duplicate message is never body-parsed and writes nothing to R2.
5. **Owner addresses, one key each.** `org-member:<organisationId>:<email>` holds `1` for a member
   whose verified address that is, or `0` (kept for a day) for anyone else. A miss reads one
   membership row by email from D1. Adding or accepting a member writes `1`, removing one deletes
   the key, and deleting the organisation deletes its keys. The roster array (`org-emails:`) and
   its whole-roster rebuild go.
6. **Agent permissions.**
   - `access-control.ts` gains `agent: ['create', 'update', 'manage']`, all held by `admin` and none
     by `user`.
   - Birth needs `create`, amend needs `update`, and reading or rotating the hook secret or issuing
     or revoking addresses needs `manage`.
   - Chat, reading, and the inbox need only membership.
   - The role comes from `locals.organisationRole()` (the session's cookie cache, else one indexed
     row) and is read only on those endpoints.
7. **`mentionsIn()`** matches ADR 0007 agent ids (`agent:<26-char id>`) and keeps place slugs.
8. **Rule 11 everywhere, and jurisdiction on ledger stubs.**
   - `PlaceHome` and `ThinkingRollup` migrate only once born, as `AgentHome` and `ThinkingLedger`
     already do.
   - Ledger stubs take the agent's jurisdiction from `LedgerScope` (null today).
9. **Two fewer rows per model call.** Ledger migration drops `reservation_day_agent_idx` and
   `reservation_created_at_idx`. An agent holds a handful of live reservations, so scanning them
   costs less than maintaining the indexes.
10. **Machine ingress skips the browser session.** `/hooks/**` requests open no Better Auth session
    and set no bookmark cookie.
11. **Chat time renders after mount** (ADR 0002: no locale-dependent text in server HTML).
12. **Places directory paging by range.** `listPublic` pages with `(created_at, id) < (?, ?)`, on
    the existing index. Before switching, `rows_read` is compared locally for the first, middle, and
    last pages and must not rise.

## Non-goals

- Model calls in chat (stage 6).
- Issued webhooks with trust levels (stage 7).
- Approvals (stage 6).
- Re-checking a member's authority at execution time (stage 6, with the action).
- Place ids (stage 6, places module).
- Pushing rotations through a Queue.
- Choosing a key for many agents at once.

## Design notes

**Why the sealed key and not a cache.** The organisation is the wrong level: each agent chooses its
models, and now its key. The agent's ledger is already read on every thought. Holding the sealed key
there turns "find the connection, load it, decrypt its credential" (three D1 reads, repeated per
fallback model) into nothing extra. The ciphertext stays as safe as it was in D1, because only the
Worker secret opens it.

**What the push costs.** A reconnect or revoke reads the organisation's agent ids from the directory
(one D1 read, a rare owner action) and calls each ledger once. That is a fan-out bounded by the
five-agent cap. It is recorded as a `scale.md` ceiling and moves to a Queue when the cap rises.
Revocation fails closed: if any push fails, the revoke reports an error and can be repeated, and the
credential is already deleted in the vault, so no new seal can be made.

**Existing agents.** An agent whose settings name no key refuses with `no_key`, and outside
production it rehearses as before. The thinking page pre-selects the organisation's only active
OpenRouter connection when there is exactly one. No production code path calls a model yet (stage 6
does), so nothing that works today stops.

**Admission and duplicates.** `admission(agentId, addressId, seen)` already costs one home call. It
now also takes `{ author, externalId }` and returns the earlier arrival when this message was stored
before. A redelivery therefore costs one RPC and nothing else.

**The member key is a point check.** Mail asks one question: "is this address a verified member of
this organisation?" One key per address answers it in one KV read. It never moves a roster, and two
membership changes never race on one key (KV allows one write per second per key). Email changes
are not offered (no `changeEmail` in the auth config); if they are, the hook must move the key.

## D1 reads after this stage

| Caller                        | Read                      | Why it stays                                        |
| ----------------------------- | ------------------------- | --------------------------------------------------- |
| Choosing an agent's key       | connection + credential   | Owner action; seals once                            |
| Reconnect or revoke           | the organisation's agents | Owner action; the bounded push                      |
| Owner address, on a KV miss   | one membership row        | Once per address per day                            |
| Role on agent admin endpoints | one membership row        | Only when the session's cookie cache lacks the role |
| Thinking pages, place actor   | `findInOrganisation`      | Unchanged from stage 4                              |

A model call, chat, inbox, trail, hook, address read, and mail admission read no D1.

## Schema

```text
ledger migration    settings + sealed_key TEXT (null = no key); DROP INDEX reservation_day_agent_idx, reservation_created_at_idx
ledger settings     body gains connectionId (string | null)
KV AUTH_KV          org-member:<organisationId>:<email> → "1" | "0" (0 expires after a day); org-emails:* no longer read
access control      agent: create | update | manage
```

## Delivery plan (test-first)

1. `thinking` domain and ports: `connectionId` in settings, `AgentKey`, the `stale` reservation,
   `ModelRequest.key`, and `rekey`. Ledger store tests on Node SQLite.
2. `integrations`: `sealConnection` and `executeSealed`, and the vault's `seal` and `openSealed`,
   with tests for a sealed call, a revoked snapshot, and a wrong key version.
3. Composition: the gateway runs on the sealed key; rotation and revocation push to ledgers; the
   settings page offers keys.
4. `agents` email: authserv-id, ambiguous `From`, sender policy, and admission with `seen`.
5. `auth`: member keys and their hooks; `listVerifiedMember`; the `agent` statements, enforced on
   routes.
6. Small items: mentions, rule 11, ledger jurisdiction, index drop, `/hooks/**`, chat time, paging.
7. Unit, architecture, type check, and E2E (agents, chat, inbox, thinking, places, invitations),
   then the pages in a browser.
