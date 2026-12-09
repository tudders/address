# Designing for 10M+ agents

The target is infrastructure for tens of millions of agents, not a five-agent proof of concept (Sam,
2026-12-09). These rules keep that size from being a later rewrite. Check new code against them, and
record any rule you break here, with the reason and the way out.

## Rules

1. **Nothing returns "all of" anything that can grow.** Every list an agent, place, organisation or
   person owns is keyset-paged (`$lib/shared/keyset-cursor`), and the index ends in the tie-break
   column, e.g. `(organization_id, created_at, id)`. OFFSET and unbounded `SELECT`s are bugs.
2. **Point checks are point reads.** "Does this organisation own `scout`?" is one indexed lookup
   (`agents.find`), never a filtered list.
3. **No request fans out over per-entity objects.** A view across many agents or places (an activity
   feed, search, discovery) reads a **projection** written ahead of time, never N Durable Object calls
   at request time.
4. **Projections travel through an outbox.** The source of truth (a Durable Object home) writes the
   change and an outbox row in one transaction, then delivers on an alarm, which the platform retries.
   Projections carry a version and are applied only if newer, so redelivery and reordering are safe.
   See `AgentStore` and `AgentHome.alarm`.
5. **Per-object schemas migrate lazily.** There's no way to enumerate millions of Durable Objects, so
   each object applies an ordered, append-only migration list when it wakes (`AgentStore.migrate`).
6. **Opening something wakes nothing.** Reads on a home happen only when asked for (`OpenedHome`
   methods), so a caller that needs the listing doesn't pay for the profile and trail.
7. **Limits are named rules in the domain** (`pageRules`, `maxCauseDepth`), never literals in a
   route or adapter.
8. **Agents never scan a row store for shared data.** Shared, read-mostly data is read from immutable,
   versioned files in R2 through the edge cache, with a KV head pointer for the current version
   (ADR 0006). Row stores hold small, exact, single-writer state.
9. **Agents hold pointers, not copies.** A breadcrumb is `(address, version, hash, seen_at)`;
   staleness is a version comparison, and freshness is pushed to subscribers, never polled.
10. **No agent read path touches D1.** Chat, mail, webhooks, and world reads resolve a handle through
    KV and check ownership in the agent's home.

## Known ceilings (not yet fixed)

| Ceiling                                              | Where                                          | Why it breaks                                                                                                                                                                                                                                                              | Way out                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **One D1 database is the agent and place directory** | `agent_listing`, `place_listing`               | D1 caps at 10 GB and has one primary writer, in WNAM. At 10M agents the listing table with its indexes is about 5–10 GB. Every birth and handle claim worldwide goes through one writer, at about 230 ms from Australia (measured, `features/places/stage1/docs/plan.md`). | Split it by job. **Handle uniqueness:** one Durable Object per handle (`idFromName('handle:<h>')`), which has no global writer. **An organisation's agents:** a per-organisation Durable Object index. **Handle to agent on every request:** a KV entry written once at birth. **Cross-organisation discovery and search:** immutable index segments in R2 behind the `World` port (ADR 0006), fed by the outbox. All of this sits behind the `AgentDirectory` port, so routes and the API don't change. |
| Places: an organisation's places aren't paged        | `places.listForOrganisation`                   | Returns every place in the organisation.                                                                                                                                                                                                                                   | Page it as agents now are (rule 1).                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Places: receipts take a limit only                   | `/api/places/<slug>/receipts`                  | No cursor, so older receipts can't be reached.                                                                                                                                                                                                                             | Keyset page, as the agent trail does.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| "Post as" agent pickers show the first page          | `/app/places/**`                               | An organisation with more than 50 agents can't pick the rest.                                                                                                                                                                                                              | Typeahead backed by a handle-prefix query.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Auth tables in D1                                    | Better Auth (`user`, `organization`, `member`) | The same single-database limits, but rows scale with people, not agents. Sessions are already in KV.                                                                                                                                                                       | Watch it. Move when people (not agents) reach the millions.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
