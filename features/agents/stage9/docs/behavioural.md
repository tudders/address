# Agents — stage 9 behaviour

Stage 9 changes how much is written, not what happens. Every example below was true at the end of
stage 6 and must still be true after stage 9, with fewer rows written. The new examples cover the
migration and the mechanisms the cuts introduce.

## Vocabulary

| Term                | Meaning                                                                                                                                                              |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rows written**    | What Durable Object SQLite reports in `rowsWritten` and bills: each table row and each index entry a statement writes.                                               |
| **Redelivery key**  | What makes a second delivery of the same message the same item: the sender's id for it (`clientId`, `Message-ID`, a webhook delivery id) together with its author.   |
| **Derived item id** | An item id computed from its redelivery key, so the item's own id is the duplicate check. Items with no sender's id (the agent's replies) get fresh ids.             |
| **Legacy item**     | An item stored before home migration 8. It keeps its id, and its redelivery key is still checked through a partial index over legacy items only.                     |
| **Turn watermark**  | How far the home's alarm has handed chat messages on to the turns Queue. Held in memory; a message's move to `thinking` is the durable record that it was handed on. |
| **First sight**     | The first item that names an entity key (a person, a locale, a place). The entity row is written then, and again only if its label changes.                          |
| **Floor**           | The fewest rows a turn can write while it stores what it stores today (about 30 combined).                                                                           |

## Definitions of done

1. As the platform, I want a plain chat turn to write at most 31 rows and a turn that acts at most
   40, home and ledger combined, so that a turn costs about a quarter less.
2. As an owner, I want nothing I can see to change: the same messages, statuses, replies, trail,
   inbox, search, item views, actions, approvals, usage, and overview.
3. As an owner, I want every guarantee stage 6 gave to hold, including for messages and mail that
   arrived before the change.
4. As the platform, I want every existing home and ledger to migrate itself when it wakes, and every
   rollup to keep working unmigrated, losing nothing, with no deploy-config change.
5. As the platform, I want the meters to report rows counted, never estimated.

## Acceptance examples

### Guarantees that must still hold

These repeat stage 6's examples. Each is already covered by a test, which must pass unchanged.

- **Chat retry.** Given Sam's client retries a message (same `clientId`, same body), it gets the
  original message back. There is one item, one receipt, one turn, and one action.
- **Changed retry.** Given the same `clientId` with a different body, the answer is `conflict` and
  nothing is written.
- **Mail redelivered.** Given an email arrives twice with the same `Message-ID` from the same
  sender, the second arrival returns the first item with `duplicate: true`. Nothing is written, and
  attachments are not stored twice (`arrivedAs` answers before R2).
- **Redelivered turn.** Given a turn message delivered twice, the second finds the message settled
  and does nothing. Or it finds an action already recorded and resumes it, never proposing a second.
- **Idempotent settle (home).** Given a message already settled, a second `settle` changes nothing
  and writes nothing.
- **Idempotent settle (ledger).** Given a reservation already settled, a second settle with the same
  id returns the first usage record and counts once in the day's total.
- **Budget reservation.** Given two thoughts racing for the last of a day's budget, only one is
  granted. Live reservations count against the cap until settled or ten minutes old.
- **Stale settings.** Given a budget or key saved after the consumer read the settings, the
  reservation is stale, and the thought re-reads before anything is called.
- **Zero budget, no model call.** Given Sam saves a $0 budget before the consumer reserves, the
  thought is refused `budget_used`. The model is never called, no action is written, and the message
  settles `refused`.
- **Lost acknowledgement.** Given the place committed the forum and the reply to the consumer was
  lost, the redelivery gets the place's first result for action A. There is one forum, one place
  receipt, and one completed action.
- **Same id, changed input.** Given a dispatch for action A with a different input hash, the place
  answers `conflict` and the action is `failed`.
- **Deliberate second action.** Given two messages asking for the same post, there are two actions
  and two posts.
- **Approval.** Given a public forum or a tainted new destination, the action waits. A grant writes
  the `grant` receipt and runs the action once through the Queue. A revoke refuses it. A second
  grant returns the first; a revoke after a grant is `conflict`. A member who is not an admin cannot
  decide.
- **Authority at execution.** Given the initiator left (or the approver was demoted) before the
  action ran, it is refused.
- **Last attempt.** Given a turn that fails on every Queue attempt, the message settles `failed`. It
  is never left `thinking`.
- **Chat feed.** Given Sam polls `GET /api/agents/<id>/messages?after=<cursor>`, he sees his message
  move `delivered → thinking → answered`, and then the reply, in that order.
- **Inbox, search, graph.** Given mail, webhooks, and chat in one home, the inbox lists them newest
  first, filters by channel, author, and locale, finds them by full-text search, and an item's view
  shows its edges, thread, causes, and replies, as in stage 3.
- **Overview.** Given an agent's thought, the organisation's thinking overview shows it, and a new
  budget, within seconds.

### Redelivery after the migration

- **New message, retried.** Given a home at migration 8, when Sam's client posts with `clientId` C
  and retries it, then the retry finds the message by its derived id and returns it. The item has
  no `(external_id, author)` index entry.
- **Message from before the migration, retried.** Given Sam posted with `clientId` C just before the
  deploy, and his client retries C after the home migrated, then the retry finds the legacy item
  through the legacy index and returns it. No second message, no second turn.
- **Mail from before the migration, redelivered.** Given an email stored before migration 8 is
  delivered again with the same `Message-ID`, then `arrivedAs` finds the legacy item and the mail
  stops before R2.
- **New home.** Given a home born after stage 9, no lookup ever reads the legacy index.
- **Two senders, one id.** Given two members both send `clientId` C, then they get two messages:
  the author is part of the derived id.
- **Ids look the same.** Given any new item, its id is 26 lowercase Crockford base32 characters, as
  before. Only its order differs, and nothing sorts items by id.

### The turn watermark

- **One message.** Given Sam posts a message, when the alarm runs, then the message is sent to the
  turns Queue, then moves to `thinking`, and no outbox row is written or deleted.
- **Several messages.** Given three members' messages arrive before the alarm runs, the alarm sends
  them oldest first, each once.
- **Send fails.** Given the Queue send throws, then the message stays `delivered`, the alarm throws,
  and the platform's retry sends it. It is never lost and never left `thinking` without having been
  sent.
- **Crash after send.** Given the object dies after the send and before `thinking` is written, then
  on the next wake the message is still `delivered` and is sent again. The consumer treats the
  second message as a redelivery: at most one action, one settle, and one reply, and, while the
  home stays in memory, one model call even when the two deliveries overlap (`turnContext` gives a
  duplicate of the running attempt nothing to do).
- **Cold start.** Given an object evicted with no turn in flight, when Sam's next message wakes it,
  then the alarm finds its position by reading back to the newest message that is no longer
  `delivered`, and sends only the new one.
- **Before the migration.** Given a home that had a `turn` outbox row waiting when it migrated, then
  that row is delivered once, through the outbox, before the watermark pass, which then finds the
  message `thinking` and skips it.
- **The agent's own words.** Given the agent's replies, they never start a turn.
- **Development.** Given `bun run dev` with no Queue bound, the placeholder answers and the message
  settles `answered` with "received", as before.

### Entities

- **First sight.** Given an email from a new sender, then the sender's entity row is written, with
  `firstSeen` the email's time.
- **Seen again.** Given a second email from the same sender with the same display name, no entity
  row is written. The item's view still shows that sender with `lastSeen` the newer email's time and
  `items` 2.
- **New label.** Given a sender first seen with no display name, and then with one, then the label
  is written once, and later items with the same label write nothing.
- **Changed label.** Given a sender's display name changes, the newest label is shown, as before.
- **Counts agree.** Given a home migrated from stage 6 with entity counters already stored, every
  item view shows the same `items` and `lastSeen` as before the migration.

### Ledger and rollup

- **Migrated ledger.** Given a ledger at migration 3 (production's) or 4, holding settings, a sealed
  key, live reservations, 35 days of usage, and daily totals, when it wakes on stage 9's code, then
  every row is still there, the budget check gives the same answer, and a live reservation settles.
- **Usage view.** Given an agent's usage view, its recent calls are listed newest first, as before.
- **Pruning.** Given usage older than 35 days and totals older than 400 days, a settlement prunes
  them in bounded batches, as before.
- **Report in place.** Given an agent's day already reported, when a later thought changes it, then
  the rollup holds the new totals for that day, with no duplicate or missing `(model, task)` row.
- **Stale report.** Given a report older (by `seq`) than the one the rollup holds, it is ignored.
- **Overview after the migration.** Given an organisation's rollup written by stage 6 code, and its
  agents' ledgers migrated, the
  overview shows the same agents, caps, and totals.

### Migration

- **Home from production's shape.** Given a home at migration 5, holding messages, an email, a
  webhook item, issued addresses, and receipts, when it wakes, then migrations 6, 7, and 8 run in
  order, each in its own transaction, and every item, receipt, address, and entity is unchanged.
- **Interrupted.** Given migration 8 fails partway, nothing it did is kept, and the home is at
  migration 7 on its next wake, which tries again.
- **Unborn.** Given a name that was never born, waking it writes nothing (`scale.md` rule 11).

### Measured

- **Plain turn.** Given a plain chat turn after one earlier turn, `rows-per-turn.test.ts` counts at
  most 24 home rows and 7 ledger rows.
- **Forum turn.** Given a turn that creates a forum, it counts at most 33 home rows and 7 ledger rows
  (9 for the ledger's first thought).
- **The meter.** Given the same forum turn on preview, the `interaction` point's `homeRowsWritten`
  equals the test's count: no row is estimated.

## Never

- A second item, turn, model call, action, post, forum, or settle because of anything stage 9
  changed.
- A message left `thinking` that was never handed to the Queue.
- A row lost from any home or ledger during a migration.
- A deploy-config change, a new binding, or a deleted class.
- A new D1 read, or a Durable Object waiting on a model.
