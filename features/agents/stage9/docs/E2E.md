# Agents — stage 9 end-to-end proof

Stage 9 adds no journey. The proof has two halves: **nothing regressed** (every existing suite passes
unchanged, plus unit tests for the new mechanisms), and **the numbers moved** (measured the same way
as stage 6, and by the replay test).

All E2E suites run against `bun run preview:e2e` (`wrangler.local.jsonc`, `APP_ENV=test`,
`DEV_OTP=111111`). There the turns Queue and its consumer run locally, an agent with no key gets the
fake model, and the local Durable Objects from stage 6 runs migrate on their first wake.

## Nothing regressed: E2E

No E2E file should need to change. Any change to an assertion is a regression to explain, not a test
to update.

| Suite                                                                     | Guarantee it proves still holds                                                                               |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `agent-chat.e2e.ts`: send, retry, and catch up by polling                 | Chat retry by `clientId` (now the derived id); `delivered → thinking → answered` in the feed (the watermark)  |
| `agent-chat.e2e.ts`: the console shows the reply                          | The turn is handed on and settled with no `turn` outbox row                                                   |
| `agent-actions.e2e.ts`: chat to forum, and the trail                      | Action recorded before dispatch; completion receipt with the action id; the trail unchanged                   |
| `agent-actions.e2e.ts`: a retried message acts once; a second acts again  | Redelivery (one item, one turn, one action); a deliberate second action                                       |
| `agent-actions.e2e.ts`: public forum waits; member cannot decide          | Approvals: waiting, grant, revoke, conflict, permission (the grant's outbox row is unchanged)                 |
| `agent-actions.e2e.ts`: initiator left before the grant                   | Authority at execution                                                                                        |
| `agent-actions.e2e.ts`: second agent reuses; outsider; other org's forum  | Reuse by label; isolation                                                                                     |
| `agent-actions.e2e.ts`: a zero budget refuses the turn                    | Zero budget means no model call, with the ledger's tables rebuilt                                             |
| `agent-inbox.e2e.ts`: webhook and chat in one store, searched and graphed | Derived ids for webhook items; search; the item view's edges, entities (`lastSeen`, `items` on read), thread  |
| `agent-inbox.e2e.ts`: an owner makes a hook secret and opens what arrived | Entities' labels in the inbox UI                                                                              |
| `agents.e2e.ts` (all)                                                     | Birth (migration 8 at birth, the legacy bound 0), addresses, trail, isolation, retried birth                  |
| `thinking.e2e.ts`: budget, refusal, overview                              | Budget reservation and refusal on the rebuilt ledger; the overview catches up within seconds (rollup upserts) |
| `thinking.e2e.ts`: the API reads and changes settings and the overview    | Settings, usage view newest first (`usage` rebuilt), overview caps                                            |
| `thinking.e2e.ts`: a chat turn shows as a `plan` thought                  | The ledger's usage for a turn                                                                                 |
| `places.e2e.ts`, `invitations.e2e.ts`, the rest                           | Untouched paths, run as the full suite                                                                        |

Run the full suite four times in a row, as stage 6 did, to catch any flake the watermark could
introduce.

## Nothing regressed: unit tests

The existing store tests (`agent-store.test.ts`, `inbox-store.test.ts`, `action-store.test.ts`,
`ledger-store.test.ts`, `rollup-store.test.ts`, `queue-turns.test.ts`, `agent-homes.test.ts`) and
`composition/turns.test.ts` pass with **no assertion changed**. The exception is an assertion about
the `turn` outbox row itself (for example, `pending()` returning a `turn` item after `post`). Those
change to assert the watermark pass instead, and each such change is listed in the commit message.

New tests, by workstream:

| Test                                                                                               | Proves                                                                                            |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `home-migration.test.ts`: a home at 5 with chat, mail, a webhook item, addresses                   | Migrations 6–8 in order; every row unchanged; `legacy_items_through` set; the old index gone      |
| `home-migration.test.ts`: a home at 7 with an action and a pending approval                        | The same from stage 6's shape; the approval still resolves                                        |
| `home-migration.test.ts`: migration 8 fails partway                                                | The home stays at 7 and retries                                                                   |
| Redelivery: a new message retried; a legacy message retried; mail redelivered before and after     | The derived id; the legacy index; `arrivedAs` before R2; conflict on a changed body               |
| Two authors, one `clientId`                                                                        | Two items                                                                                         |
| `itemIdOf` (`item.test.ts`)                                                                        | Deterministic; 26 base32 characters; author-scoped                                                |
| Entities: first sight, seen again, a new label, a changed label                                    | 0 rows for a known key; computed `lastSeen` and `items` equal stage 6's counters on the same data |
| Watermark: one, several, send throws, crash after send, cold start, legacy outbox row, placeholder | Each "turn watermark" example in `behavioural.md`                                                 |
| Meters: the post's and the alarm's rows reach `homeRows` and `turnContext`                         | Counted, not estimated                                                                            |
| Ledger migration 5 from 3 and from 4, with live reservations, usage, pending days                  | Every row copied; budget answers unchanged; a live reservation settles; usage view order          |
| Rollup: a report upserts in place; a stale report is ignored                                       | No duplicate or missing `(model, task)` row                                                       |

## The numbers moved

### Measured the same way as stage 6

On preview (`bun run preview:e2e`), in the browser, as stage 6's browser check:

1. Sign in, birth Scout with no key (the fake model answers on `plan` as Claude Haiku 5.5).
2. In chat, send "Create a forum called Allotment Swap" as **Scout's first thought** (so the ledger
   number compares with stage 6's 12). Wait for the reply.
3. Read the consumer's `meter` log line (`"stream":"interaction","phase":"action"`) from the preview
   terminal. Record `homeRowsWritten`, `ledgerRowsWritten`, `homeBytes`, `ledgerBytes`, and
   `platformPaidMicroUsd`.
4. Send "What can you do?" and record the `phase: turn` line (a plain turn: home and ledger rows).
5. Send "Create a public forum called Seed Library". Record the waiting turn, then grant it as the
   admin and record the granted action's line.

Stage 6's numbers were read the same way: 41 home and 12 ledger rows for the first forum, 39 for a
waiting turn, and 28 for the granted action. Stage 6's home figure is one row below what was
written, because the post estimated its outbox row. Stage 9's are exact.

### Measured by replay

`bunx vitest run src/lib/composition/rows-per-turn.test.ts`. It replays the stores' statements in a
SQLite-backed Durable Object in Miniflare and counts the platform's `rowsWritten`. It prints a
per-statement breakdown for each path. Its expectations are the baseline today. Workstream C moves
them to the measured after-numbers, which must meet the targets:

| Path                          | Baseline (home / ledger / not metered) | Target       |
| ----------------------------- | -------------------------------------- | ------------ |
| Plain turn, first in a ledger | 33 / 12 / 8                            | 24 / 9 / 8   |
| Plain turn, later             | 33 / 10 / 6                            | 24 / 7 / ≤ 4 |
| Forum turn                    | 42 / 10 / 6                            | 33 / 7 / ≤ 4 |
| Turn waiting for approval     | 40 (home)                              | 31           |
| Granted action                | 29 (home)                              | 26           |
| Email arriving, short / 5 KB  | 14 / 14                                | 10 / 10      |
| Email redelivered             | 0                                      | 0            |
| Bytes per plain turn          | ~1,640 home, ~370 ledger               | Not higher   |

"Not metered" is the ledger alarm's `DELETE pending_report` plus the rollup's report. The two
`setAlarm` rows per turn come on top. They are not SQL, so the test cannot count them, and they are
the same before and after.

The plan's measurement table records both columns, and the preview meter must equal the replay for
the forum turn's home rows. If they differ, the cause is found before the stage is called done.

## Checks before handing off

- `bun run test:unit`; `bun run lint` (Prettier, ESLint, `architecture:check`, database check);
  `bun run check` (svelte-check, 0 errors).
- The full E2E suite on `preview:e2e`, four runs.
- The browser check above, with the console free of app errors.
- `NEXT.md`, `scale.md`, and `stage7/handover.md` updated (workstream C).
