# Agents — stage 6 plan

| Field     | Value                                                                                                                                                                                                                                                                                                                                                                                                |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Feature   | `agents`, with `places`, `thinking`, and `auth`                                                                                                                                                                                                                                                                                                                                                      |
| Stage     | `stage6`: one accountable action                                                                                                                                                                                                                                                                                                                                                                     |
| Owner     | `agents` (`src/lib/modules/agents/`); `places` for place ids and action ids; `thinking` for the model call and the `self` part; `auth` for the authority re-check; composition for the turns consumer and the meters                                                                                                                                                                                 |
| Type      | First real turn: owner chat, through a Queue, to one durable, retry-safe, traceable, measured action                                                                                                                                                                                                                                                                                                 |
| Decisions | [ADR 0005](../../../../docs/architecture/decisions/0005-prompt-injection-defence.md) (gains rule 5b and `self`), [ADR 0007](../../../../docs/architecture/decisions/0007-identity-is-an-id-addresses-are-issued-by-the-agent.md)                                                                                                                                                                     |
| Reviews   | [Astra](../../../../docs/architecture/review-2026-12-12-astra.md) findings 1–2 and "smallest useful next experiment"; [third opinion](../../../../docs/architecture/third-opinion-2026-12-10-global-scale.md) §1, §3; [Neon](../../../../docs/architecture/review-2026-12-10-neon-feedback.md) ADR 0005 deep dive, §2.3, §5, §6; [`scale.md`](../../../../docs/architecture/scale.md) rules 3, 9, 10 |
| Handover  | [`stage6/handover.md`](../handover.md)                                                                                                                                                                                                                                                                                                                                                               |

## Outcome

The owner asks Scout in chat to "Create a forum called Allotment Swap". The message goes through the
turns Queue to a model on Scout's own key, within Scout's budget. Scout proposes one action, the home
records it before anything happens, authority is checked again, and the place creates the forum
once, however many times the work is retried. The owner can follow the instruction to the place's
receipt through one action id, and the stage reports what that cost: rows in the home and the
ledger, bytes kept, and the split between owner-paid and platform-paid.

## Scope

| #   | Item                     | Module                  | What                                                                                                                                                                                                                                                                                                                                                                    |
| --- | ------------------------ | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Place ids                | `places`                | Every place is `place:<placeId>`, the id it already has. The slug becomes an optional label, unique within an organisation. D1 migration `0013` drops `place_listing_slug_idx` and adds a unique `(slug, organization_id)` index. A path segment that is a place id is looked up by id; anything else is a label. Old slug URLs still resolve. New receipts target ids. |
| 2   | Action ids in places     | `places`                | `open`, `startThread`, and `reply` take an optional action `{ id, inputHash }`. The place commits it on the receipt with the result. Same actor, same id, same hash returns the first result; a different hash is `conflict`. Creating a forum keeps the place id the action allocated, and reconciles an uncertain open before releasing the directory claim.          |
| 3   | The turns Queue          | `agents`, composition   | `AgentHome` hands a stored chat message to the `TURNS` Queue (a pointer, never the body). The consumer in `worker.js` passes each message to the internal `/hooks/turns` route, which runs the turn. The model call happens there, never inside a Durable Object.                                                                                                       |
| 4   | The first model          | `thinking`, composition | A fake model first: a scripted planner on the rehearsal gateway, used wherever an agent has no key outside production. Then the cheapest model in the catalogue's `plan` route, Claude Haiku 5.5, through OpenRouter on the agent's sealed key. The `plan` route is reordered to start with it.                                                                         |
| 5   | The action record        | `agents`                | The home stores one proposed action per turn: initiator, tool, destination, visibility, the agreed input, and its hash. It allocates the action id (and, for a forum, the place id) before dispatch. It then records the place's result and a completion receipt that carries the action id.                                                                            |
| 6   | Rule 5b: taint           | `agents`, `thinking`    | A turn that read content, or a tainted `self` reply, is tainted. Its actions are bounded by tool, destination, and count (one per turn). A tainted forum creation, a tainted post to a place the agent never acted on, and any public forum wait for an Approval.                                                                                                       |
| 7   | Approval                 | `agents`, routes        | One `Approval` record in the home, shown in the agent's activity. `POST /api/agents/<id>/approvals/<approvalId>` with `grant` or `revoke` writes a `grant` or `revoke` receipt. Only an admin (`agent: manage`) may resolve one. A grant queues the action for the consumer.                                                                                            |
| 8   | `self`                   | `agents`, `thinking`    | The agent's own replies are stored with trust `self`, sent to the model as `assistant`, never screened or wrapped, and never a root cause. A reply from a tainted turn is a tainted `self`, and a turn that reads one is tainted. Home migration 7 rewrites existing agent replies from `content` to `self`.                                                            |
| 9   | Authority at execution   | composition, `auth`     | Before dispatch the consumer reads the initiator's membership row from the D1 primary (and, for an approved action, the approver's role). A member removed since asking is refused. This is the check that later closes the member-address KV lag for mail.                                                                                                             |
| 10  | Idempotent birth         | `agents`                | `POST /api/agents` takes an optional `clientId`. D1 migration `0014` adds `agent_listing.birth_key`, unique per `(born_by_user_id, birth_key)`. A retry resolves to the same agent; a changed body is `conflict`. A failed home birth is checked against the home before the listing is released.                                                                       |
| 11  | Reuse by label           | `places`, composition   | A `create_forum` action whose label the organisation already uses resolves to that place instead of making a second one. The home records a `find` receipt. A second agent asked for Allotment Swap reuses it.                                                                                                                                                          |
| 12  | Meters                   | composition, `thinking` | Analytics Engine dataset `address_meters` (binding `METRICS`) with two streams, `interaction` and `security`. Each completed action reports home and ledger rows written, retained bytes, owner-paid and estimated platform-paid cost. Nothing is written to D1 or SQLite for telemetry.                                                                                |
| 13  | Deploy config (approved) | config                  | `wrangler.jsonc` and `wrangler.local.jsonc` gain the `TURNS` producer, its consumer (`max_concurrency: 1`, `max_batch_size: 6`, `max_retries: 3`), and the `METRICS` dataset. `scripts/check-wrangler-configs.ts` checks queues and datasets. Nothing is deployed.                                                                                                      |

## Decisions

Taken with Sam on 2026-12-12:

1. **First model.** A fake model first, then the cheapest OpenRouter model in the catalogue's `plan`
   route (Claude Haiku 5.5, $0.10 / $0.50 per million tokens), called on the agent's own sealed key.
2. **Approval contract.** One `Approval` record in the agent's home, shown in activity, resolved by
   `POST /api/agents/<id>/approvals/<approvalId>` with a `grant` or `revoke` receipt. The approver is
   an admin holding `agent: manage`. **Deferred:** a separate `agent: approve` permission. Add it
   when organisations want members who may approve but not manage secrets and addresses.
3. **Place ids.** Each place gets a permanent `place:<id>`, and the slug becomes an optional label
   scoped to the organisation. Migration `0013` drops `place_listing_slug_idx` and adds an
   organisation-scoped unique index. Old slug URLs still resolve. This is the first workstream.
4. **Deploy config.** The turns Queue (`max_concurrency: 1`, `max_batch_size: 6`) with its consumer,
   and an Analytics Engine dataset for `interaction` and `security`, in every config that needs them.
   `check-wrangler-configs.ts` keeps passing. Nothing is deployed.
5. **Retry rule.** Before dispatch, the home persists the action id and an input hash. The place
   commits that action id with its result. The same actor with the same input gets the first result
   back. A changed input returns a conflict. A deliberate second action gets a new id.

Calls made while writing these documents (open to change before code starts):

6. **The proposal is JSON in the answer, not native tool calling.** `ModelGateway` returns text and
   has no tool parameters. The turn's instructions describe two tools and one answer shape, and the
   agents domain parses it. Anything that does not parse is a plain reply and never acts. Native tool
   calling waits until a second tool family needs it.
7. **`plan` starts with Haiku.** Stage 6 is the first caller of the `plan` route, so reordering it
   (`haiku → gemini flash → sonnet`) changes nothing in use today. An agent's own route still wins.
   Promote Sonnet if the meters show Haiku's proposals failing to parse or being wrong.
8. **Two tools.** `create_forum` (the journey) and `post` (needed to prove "a deliberate second
   action makes two posts" and the lost acknowledgement on a post). Nothing else.
9. **Where content comes from.** A stage 6 turn reads the last 10 chat messages (owner messages are
   `instruction`, replies are `self`), plus the newest three inbox items that arrived after the
   previous chat message, each with its stored trust. Stranger mail is therefore what makes a turn tainted. That
   is real, and it is the case rule 5b exists for.
10. **Reuse is by label, not search.** "A second agent finds Allotment Swap" is proved through the
    organisation-scoped label: the place module answers with the existing place. Search-based
    discovery stays in stage 12 (journey step 6).
11. **The consumer runs inside the SvelteKit bundle.** `worker.js` cannot resolve `$lib` imports, so
    its `queue()` handler hands each message to an internal `/hooks/turns` route with a per-call
    token, as `email()` already does for `/hooks/mail`.
12. **`bun run dev` keeps the placeholder.** In dev, `AgentHome` runs in the separate runtime Worker,
    which has no D1, KV, or secrets. The home picks the Queue only when `env.TURNS` is bound, so dev
    still answers "received". Preview (`wrangler.local.jsonc`), E2E, and production use the Queue.
    The browser check runs on preview.
13. **Authority reads D1.** The re-check reads one `base_auth_member` row through a
    `first-primary` session, not the KV member key, so neither KV lag nor replica lag applies. It is
    one row per executed action. The KV lag itself sits on the mail path, which cannot start a turn
    until stage 7; that stage reuses this check.

## Where the code differs from the handover

- **Fresh ids come from the application layer, not the store.** `PlaceStore.open` is already
  idempotent per place id. The second forum comes from `createPlace` allocating a new id on every
  call, and the second post from `openPlace().reply` doing the same. The fix is in both layers.
- **`PlaceStore` has no migration list.** Its schema is `CREATE … IF NOT EXISTS`, re-run on every
  wake. Stage 6 gives it a versioned list like `AgentStore`, starting with the action columns.
- **A retried open finds its receipt by the slug target.** Once targets are ids, it must look up the
  first `create` receipt by order, not by target.
- **The agent's replies are stored as `content`** (`agent-store.ts`, "never an instruction to
  itself"), while ADR 0005 and `thinking/domain/prompt.ts` call them `instruction`. Both change to
  `self`.
- **`Turn` carries the body.** The `Turns` port hands the full message to `begin`. The Queue gets
  only `{ agentId, messageId }`; the consumer reads the turn from the home (`scale.md` rule 9).

## Design notes

**One turn, start to end.**

1. The owner posts in chat. The home stores the message, its receipt, and a `turn` outbox item (as
   in stage 2).
2. The alarm hands the turn to `TURNS` and marks the message `thinking`.
3. The consumer asks the home for the turn's context. A settled message ends here. A message that
   already has an action skips the model and resumes at step 6.
4. `think({ task: 'plan' })` screens, routes, reserves, and calls the model. A refusal (`no_key`,
   `budget_used`) settles the message `refused`, and nothing else happens.
5. The answer is parsed. A plain reply settles the message. A proposal goes to `home.propose`. In
   one transaction, the home checks the root (the message must be an `instruction`) and the bounds,
   then stores the action, as `ready` or `awaiting_approval` with an `Approval`.
6. For a `ready` action, the consumer re-checks authority, then dispatches to the place with the
   action id.
7. `home.complete` records the result. It writes the completion receipt (carrying the action id and
   caused by the instruction's receipt, or by the grant), and the reply, in one transaction.
8. The consumer writes the `interaction` point, and a `security` point for the gate decision.

**Retries.** Every step after 5 is keyed by the action id. If the consumer dies after the place
commits, the Queue redelivers. The home returns the `ready` action, the place returns its first
result for the same id and hash, and `complete` writes once. A redelivery before step 5 may pay
for a second model call, but `propose` is unique per message, so it never makes a second action.

**Approval.** A waiting action settles the turn with a reply saying it needs an admin. A grant writes
the `grant` receipt, moves the action to `ready`, and puts an `action` item in the outbox. The alarm
sends it to `TURNS`, and the consumer runs steps 6–8, re-checking both the initiator and the
approver. A revoke writes the `revoke` receipt and refuses the action. Neither ever calls a model.

**Taint is decided by the home, from what it gave the turn.** `turnContext` reports `tainted`
because it built the parts. The consumer passes the flag back to `propose`, and the home ORs it with
its own recomputation of the same selection, so a wrong `false` from the consumer can never remove
taint. Writing nothing in `turnContext` keeps that call read-only.

**Platform-paid cost is an estimate.** The rows the home and ledger report, the Durable Object
calls, the three Queue operations per message, and the D1 rows of a place claim are priced from a
dated table in `composition/meters.ts`. These are Workers Paid list prices: SQLite rows written at
$1.00 per million, Durable Object requests at $0.15 per million, Queue operations at $0.40 per
million. The weekly reconciliation against GraphQL billing (Neon §6.4) is what makes it true.

## D1 reads after this stage

| Caller                           | Read                            | Why it stays                                                       |
| -------------------------------- | ------------------------------- | ------------------------------------------------------------------ |
| Executing an action              | one member row, primary session | The authority re-check; once per executed action, never per turn   |
| `create_forum` with a used label | one listing by `(slug, org)`    | Reuse; only when the claim says the label is taken                 |
| `post` to a forum named by label | one listing by `(slug, org)`    | Resolving the destination; a proposal naming `place:<id>` skips it |
| Birth with a `clientId`          | one listing by birth key        | Owner action; finds the agent of a retried birth                   |
| Opening a place by URL           | one listing by id or label      | Unchanged in kind from stage 5                                     |

A turn that only replies reads no D1. Choosing keys, owner addresses, roles, thinking pages, and the
place actor are unchanged from stage 5.

## Schema

```text
D1 0013            place_listing.slug nullable; DROP INDEX place_listing_slug_idx;
                   UNIQUE INDEX place_listing_slug_organization_id_idx (slug, organization_id)
D1 0014            agent_listing + birth_key TEXT; UNIQUE INDEX agent_listing_birth_key_idx (born_by_user_id, birth_key)
home migration 7   action, approval tables; receipt + action_id; agent replies' trust → 'self'
place migration 2  versioned migrations begin; place.slug nullable; receipt + action_id, input_hash;
                   UNIQUE INDEX receipt_action_idx (actor, action_id) WHERE action_id IS NOT NULL
ledger             no schema change; reserve and settle report rowsWritten and databaseSize
Queue              address-turns (producer TURNS; consumer max_concurrency 1, max_batch_size 6, max_retries 3)
Analytics Engine   address_meters (binding METRICS); streams interaction, security
```

Shapes are in [`models.md`](models.md).

## Build order (test-first)

1. **Places (workstream A, first).** Ids, labels, migration `0013`, slug resolution, action ids on
   `open`, `startThread`, and `reply`, claim reconciliation, and reuse by label. Store tests on Node
   SQLite, including a lost acknowledgement after commit.
2. **Config and meters (workstream B, first commit).** Wrangler configs, the check script, `Env`
   types, and `composition/meters.ts` with a no-op writer when `METRICS` is absent. A and C build
   against these.
3. **The home (workstream C).** `self`, home migration 7, the action and approval records, the
   policy, the proposal parser, `turnContext`, `propose`, `complete`, `resolveApproval`, the Queue
   producer, idempotent birth and migration `0014`, and the approvals API and UI.
4. **Thinking and the consumer (workstream B).** The `self` part, `plan` reordered, ledger rows in
   `Thought`, the fake planner, `/hooks/turns`, and `worker.js` `queue()`. Tested first against
   in-memory homes and places, then wired to A and C.
5. **Real model.** The same consumer on the agent's sealed key with Haiku 5.5, tested through the
   OpenRouter gateway with a recorded response. Then one real call on preview with Sam's key, if Sam
   provides one.
6. **Proof (workstream D).** Unit, architecture, type check, lint on project files, and the full E2E
   run. Then the browser check on preview, and the measurement table below.

## Workstreams

Each workstream owns its files outright; nothing below is edited by two of them. The split follows
the module boundaries the code already has, with one adjustment from the obvious one: **the Queue
producer belongs to C, not B**. It is an agents adapter, and swapping it in means editing
`agent-home.do.ts`, which C changes anyway for the new RPCs.

| Workstream                                 | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Depends on                                                                                                                                                                     | Runs in parallel with                                    |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| **A. Places: ids and action ids**          | `src/lib/modules/places/**`; `src/routes/api/places/**`; `src/routes/app/places/**` (`[slug]` becomes `[place]`); `src/lib/composition/places-api.ts` and its test; `src/lib/composition/actor.ts`; `drizzle/0013_*.sql` and its `drizzle/meta` snapshot and journal entry; `tests/e2e/places.e2e.ts`; `docs/project/behaviour/places/forum.md`                                                                                                                                                                        | Nothing. Starts first.                                                                                                                                                         | B and C from the start                                   |
| **B. Turn pipeline: Queue, model, meters** | `src/lib/modules/thinking/**`; `src/lib/composition/thinking.ts`; new `src/lib/composition/turns.ts`, `turns.test.ts`, `meters.ts`, `meters.test.ts`; new `src/routes/hooks/turns/+server.ts`; `worker.js`; `wrangler.jsonc`; `wrangler.local.jsonc`; `scripts/check-wrangler-configs.ts`; `worker-configuration.d.ts` (generated by `bun run gen`); `docs/architecture/scale.md`; `docs/project/behaviour/thinking/*`                                                                                                 | Its first commit (configs, `Env`, `meters.ts`) depends on nothing. `turns.ts` is written against the ports in `models.md`, with fakes, and is wired to A and C once they land. | A and C; only the consumer's final wiring waits for them |
| **C. The home: actions, approvals, birth** | `src/lib/modules/agents/**` (including the new `adapters/cloudflare/queue-turns.ts`, `agent-home.do.ts`, `agent-store.ts`, the domain `action`, `approval`, `policy`, `proposal`, and `turn` files, `birth-agent.ts`, and `adapters/d1/schema.ts`); `src/routes/api/agents/**` (new `approvals` routes, birth `clientId`); `src/routes/app/agents/**`; `src/lib/composition/agents-api.ts`; `drizzle/0014_*.sql` and its meta entry; `docs/project/behaviour/agents/*`; ADR 0005 (amended); `docs/neon/expo-client.md` | B's first commit (`env.TURNS` in `Env`, `meters.ts` for the approval route's `security` point). Migration `0014` is generated after A's `0013` is on the branch.               | A and B                                                  |
| **D. Proof: E2E and the browser**          | `tests/e2e/**` except `places.e2e.ts` (new `agent-actions.e2e.ts`; `agent-chat.e2e.ts`, `agents.e2e.ts`, and `thinking.e2e.ts` updated); this stage's measurement table; `features/agents/NEXT.md` status; `features/agents/stage7/handover.md`                                                                                                                                                                                                                                                                        | A, B, and C merged. Tests can be written from `E2E.md` while they build, but run only at the end.                                                                              | Writing: with everything. Running: alone, last           |

Rules that keep them apart:

- **Contracts first.** The port shapes in `models.md` (home RPCs, place actions, queue message,
  meter points) are the interface. If one needs to change, the owner changes `models.md` in the same
  commit and says so to the others.
- **D1 migrations are numbered at merge.** A merges `0013` first. If C finishes first, C takes
  `0013` and A regenerates; whoever lands second runs `bun run db:generate` again. The journal is
  never hand-merged.
- **`Env` is generated.** Only B edits wrangler configs and runs `bun run gen`. A and C read
  `env.TURNS` and `env.METRICS` from B's first commit.
- **Module entry points.** Each workstream edits only its own module's `client.ts` and `server.ts`.
  B's composition imports what A and C export; it never reaches inside their modules.

## Measurements (filled in after the build)

From the browser check on preview (`bun run preview:e2e`, 2026-12-12), the journey "Create a forum
called Allotment Swap", read from the `meter` log lines the consumer prints outside production. The
agent had no key, so the fake model answered on the `plan` route as Claude Haiku 5.5:

```text
meter {"stream":"interaction","phase":"action","outcome":"completed","tool":"create_forum",
  "model":"anthropic/claude-haiku-5.5","queueAttempt":1,"homeRowsWritten":41,"ledgerRowsWritten":12,
  "homeBytes":172032,"homeBytesDelta":0,"ledgerBytes":61440,"modelAttempts":1,
  "ownerPaidMicroUsd":0,"platformPaidMicroUsd":55.25,"latencyMs":51}
```

| Measure                                  | Value                             | Note                                                                                                                                                                                                                       |
| ---------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home rows written per completed action   | 41                                | Arrival, delivery, turn, and completion. The cursor's `rowsWritten`, so index entries count. The same 41 for each `post`; 39 for a turn that ends waiting for approval, and 28 for the granted action that follows it.     |
| Ledger rows written per completed action | 12                                | Reserve and settle (10 for each later turn the same day)                                                                                                                                                                   |
| Home and ledger bytes after the action   | 172,032 and 61,440                | `databaseSize`. The delta is 0: SQLite grows by whole pages, so one action fits in pages already allocated.                                                                                                                |
| Owner-paid cost                          | $0                                | Zero in rehearsal: no key, so nothing is billed to the owner. On Haiku 5.5 it is the thought's recorded cost.                                                                                                              |
| Estimated platform-paid cost             | 55.25 µUSD ($0.000055) per action | From the dated price table: 53 SQLite rows ($1/M), 7 Durable Object requests ($0.15/M), and one Queue message (3 operations, $0.40/M). It is not zero in rehearsal; it excludes D1 and place rows, which are out of scope. |
| Model attempts and Queue attempts        | 1 and 1                           | Every turn in the check succeeded on the first attempt                                                                                                                                                                     |

**The trigger has fired.** 41 home rows plus 12 ledger rows is 53 per action, more than three times
the 15-row line, so the row diet (stage 9) comes forward. The fake model is not the cause: the rows
are the home's and the ledger's own writes, and a real model writes the same ones.

Trigger (Neon §6.3): more than 15 home and ledger rows per action, combined, brings the row diet
forward.

## Out of scope

- Turns started by mail or webhooks, and issued webhooks with trust levels (stage 7).
- Live chat, streaming, and pushing approvals live (stage 8); approvals are polled.
- Native tool calling in the gateway; more tools than `create_forum` and `post`.
- A separate `agent: approve` permission (deferred, decision 2).
- Approval expiry. A pending approval waits until resolved, and the execution-time re-check guards
  a late grant.
- An allowance per chain of actions, and daily action caps (stage 11). The only count bound is one
  action per turn.
- Search-based discovery of places (stage 12).
- Reconciling an action left `ready` after every Queue retry failed. It shows as unconfirmed, and
  re-dispatching it is safe, but nothing re-dispatches it yet.
- A dead-letter queue. The final attempt settles the message `failed` instead.
- Running the Queue under `bun run dev`.
- Place and D1 rows in the meters, and the weekly GraphQL reconciliation.
- Rewriting receipts stored with slug targets; they stay as written.
- Moving the consumer, or the rekey push, to a separate runtime Worker or Queue.
- Retiring `PlaceHome` or choosing ADR 0009's storage.
- Deploying, applying migrations `0013`–`0014` remotely, or removing lazy adoption. Each needs Sam's
  OK.
