# Agents — stage 4 plan

| Field     | Value                                                                                                                                                                                                                               |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Feature   | `agents` (and the stub function every Durable Object uses)                                                                                                                                                                          |
| Stage     | `stage4` — foundation: the home owns itself                                                                                                                                                                                         |
| Owner     | `agents` bounded context (`src/lib/modules/agents/`); `auth` for the member-address projection; `thinking` for the never-born rule                                                                                                  |
| Type      | Foundation slice (no new product surface)                                                                                                                                                                                           |
| Decisions | [ADR 0004](../../../../docs/architecture/decisions/0004-agents-live-in-durable-objects-memory-is-a-graph-index.md), [ADR 0007](../../../../docs/architecture/decisions/0007-identity-is-an-id-addresses-are-issued-by-the-agent.md) |
| Review    | [2026-12-09](../../../../docs/architecture/review-2026-12-09-scale-and-expansion.md) findings 1, 2, 6, 9, 12                                                                                                                        |

## Outcome

An agent's home records who owns it, who made it, and where it lives, and it is the one that says
"not yours". No chat send, poll, inbox read, trail read, webhook, email, or address change reads D1.
A name that was never born stores nothing. An organisation can birth five agents.

## Scope

1. **Owner in the home.** Home migration 6 adds `organization_id`, `born_by`, and `jurisdiction`
   to `profile`. Birth writes them in the same transaction as the `create` receipt.
2. **Backfill, once per home, lazily.** A home born before stage 4 has no owner and answers
   `unowned`. The homes adapter then reads the listing once (`findById`), calls `adopt`, and
   retries. `adopt` writes the owner and a `grant` receipt on `agent:<id>/owner` by
   `platform:directory`. It only ever fills an empty owner: a second adopt changes nothing.
3. **The home refuses a mismatch.** Every owner-scoped call carries `{ agentId, organizationId }`
   (`HomeKey`). The home answers `not_found` when it was never born or belongs to another
   organisation; the adapter turns that into `AgentNotFoundError` (404, as today).
4. **D1 off the agent paths.** `openHome`, `sendMessage`, `amendAgent`, `rotateHook`,
   `issueAddress`, `revokeAddress`, `receiveHook`, `receiveEmail`, and `receiveTranscript` stop
   calling `findInOrganisation`/`findById`. Opening a home wakes nothing; its first read is the
   ownership check.
5. **Owner addresses without D1.** `auth` keeps each organisation's member addresses in `AUTH_KV`
   (`org-emails:<organisationId>`), rewritten on every membership change and filled from D1 on a
   miss. Email reads it only when the sender's domain passed DMARC.
6. **One stub function.** `durableObject(namespace, name, jurisdiction)` in
   `$lib/platform/cloudflare/durable-objects.ts` derives every stub: agent homes, thinking ledgers
   and rollups, place homes, the auth rate limiter. Jurisdiction is recorded at birth in the home,
   the listing (D1 migration), and each mail route. Its value is `null` (no jurisdiction) for now.
7. **Never born stores nothing.** `AgentHome` and `ThinkingLedger` run migrations only for an object
   that was born (or on its first write). Reads on an unborn object answer "not found" or defaults
   and create no tables.
8. **Five agents per organisation.** `agentRules.perOrganisation = 5`. Birth reads at most five
   listing ids on the existing `(organization_id, created_at, id)` index and refuses the sixth with
   403 `agent_limit`. No `count(*)`.
9. **`head_sampling_rate`** in `wrangler.jsonc` observability: 0.1 for logs and traces (approved by
   Sam 2026-12-12).

## Non-goals

Places owning themselves (finding 1 says "same for places"; their own stage). The D1 reads that
remain, listed below. Rows per arrival (stage 5). Choosing a jurisdiction at birth, and how a
URL-addressed request learns a home's jurisdiction (needed before the first non-default one).
Ownership transfer. A per-user cap.

## Design notes

**Why the owner addresses are not pushed into each home.** `NEXT.md` said "live in the home, pushed
on membership change". An organisation with 100,000 agents would make one membership change into
100,000 home writes, which is the fan-out `scale.md` rule 3 forbids. One KV key per organisation is
one write per change and one read per authenticated mail. KV can take up to 60 s to show a change,
so a removed member's authenticated mail can still count as an instruction for that minute. That
lag is accepted and written down here.

**Why backfill is lazy.** Production holds one agent; development databases hold a few. A sweep
needs an internal endpoint or a script with production credentials. Lazy adoption needs neither,
runs once per home, and is the only code that still reads the listing on an agent path. Remove it
(`ownerOf` in `createAgentHomes`) once every listing's home has answered owned; recorded in
`NEXT.md`.

**What "opening" means now.** `OpenedHome` no longer carries a listing. Each read sends the caller's
organisation, so a poll stays one Durable Object call. The agent page awaits `profile()` first (the
ownership check, replacing the D1 read) and streams the rest.

**Issuing an address** needs the agent's name for the local part, and the route must be written
before the home records the grant. So issuing reads the profile (the ownership check), writes the
route, then records the grant: two home calls for a rare action.

## D1 reads that remain on purpose

| Caller                                        | Read                       | Why it stays                                                     |
| --------------------------------------------- | -------------------------- | ---------------------------------------------------------------- |
| Birth                                         | `listForOrganisation`-like | The cap (five ids), plus the `register` write                    |
| Agents list (`/api/agents`, console)          | `listForOrganisation`      | The directory is the only enumeration                            |
| Thinking pages (`scopeOf`), acting in a place | `findInOrganisation`       | Not agent paths in this stage's list; next when those paths move |
| Lazy adoption                                 | `findById`                 | Once per pre-stage-4 home, then removed                          |
| Profile projection from the home's alarm      | `project` (write)          | The directory is a projection of the home                        |
| Owner addresses, on a KV miss                 | `listMembers`              | Once per organisation until its key exists                       |

## Schema

```text
home migration 6   profile + organization_id TEXT · born_by TEXT · jurisdiction TEXT  (null until adopted)
D1 agent_listing   + jurisdiction TEXT (null = none)
KV MAIL_ROUTES     mail:<local part> → { agentId, addressId, jurisdiction }
KV AUTH_KV         org-emails:<organisationId> → ["owner@example.org", …]
```

## Delivery plan (test-first)

1. Domain: `agentRules.perOrganisation`, `AgentLimitError`, `Jurisdiction`, `HomeKey`, `HomeOwner`.
2. Store: migration 6, owner on birth, `owner()`, `adopt`, `isBorn()`; never-born tests on Node
   SQLite. `LedgerStore` the same.
3. Durable Objects: owner check in `AgentHome`, the adapter's `not_found`/`unowned` handling and
   adoption, `durableObject()` everywhere.
4. Application: every use case without the directory read; the cap; email owners after DMARC.
5. `auth`: member-address projection and its hooks; composition reads it.
6. Routes and the agent page; D1 migration for `jurisdiction`.
7. Unit, architecture check, type check, the agents and inbox E2E suites, then the page in a browser.
