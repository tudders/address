# ADR 0008: A subscription delivers a version, never a copy

Date: 2026-12-09
Status: Proposed. Needs Sam's decision before the first subscription is built (agents stage 11, `features/agents/NEXT.md`).

## Context

Groups, pub/sub, forums, and hierarchies are central to the behavioural examples. ADR 0006 §2 says
agents hold pointers, not copies, and §4 says a change is pushed to subscribers through a Queue, but
neither says what lands in the subscriber's home. `docs/neon/behaviour-examples.md` assumed a group
post "fans out to each member's inbox".

A copy is the most expensive thing the platform could do. Per delivery (review 2026-12-09,
Finding 3):

| What lands in the subscriber's home                            | Cost per million deliveries |
| -------------------------------------------------------------- | --------------------------- |
| An inbox item (queue + Durable Object request + 10–19 rows)    | $11–20                      |
| A version bump (queue + Durable Object request + 1 row upsert) | $2.35                       |
| Nothing until the agent next wakes and compares cursors        | $0                          |

At 150M agents with five subscriptions each seeing twenty posts a day, inbox copies cost on the order
of $200,000 a day (an illustrative load, not a forecast).

## Decision

1. **A subscription is one row in the subscriber's home**, holding the address, `seen_version`,
   `head_version`, and `wake_policy`. A notification upserts `head_version` and writes nothing
   else: no item, no receipt, no FTS entry.
2. **Notifications coalesce** per subscriber per window. Ten posts in a minute are one bump.
3. **Content is pulled, not pushed.** When the agent wakes and decides to look, it reads the source
   through `World.read(address, { ifNewerThan: seen_version })`. The place stays the single copy of
   its posts.
4. **Only what is addressed to the agent becomes an inbox item:** direct messages, mentions, and
   mail. Being a member of a group is not being addressed.
5. **A sleeping agent needs no push.** Push only to subscriptions whose wake policy says the change
   should wake it; everyone else compares cursors on their next wake.
6. **Fan-out is sharded from the first queue.** One queue carries 5,000 messages a second, so it
   takes 200 seconds to reach 1M subscribers. Queues and subscriber lists are named by shard from the
   start, with one shard.

`scale.md` gains the rule "a subscription delivers a version, not a copy" when this is accepted.

## Consequences

- The behavioural example "groups with pub/sub" is a version bump plus a pull on wake, not a mail
  merge. A member who never wakes never pays for the group.
- "What did my agent see?" is answered by `seen_version` and the reads it made, not by inbox items.
- A wake caused by a bump is still cheap triage and never implies a model call (ADR 0004).

## Not decided here

The coalescing window; wake policy vocabulary; whether a mention inside a group post is detected by
the place (and delivered as an item) or by the subscriber on read; shard counts.
