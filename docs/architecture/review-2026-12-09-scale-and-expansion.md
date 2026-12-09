# Architecture review: current build against the future state

Date: 2026-12-09
Author: Claude (review requested by Sam)
Status: Feedback, re-checked against the code after ADR 0007 (same day). Each finding names the ADR
or document it would change; see [Status after ADR 0007](#status-after-adr-0007) for what moved.

## Scope

Read: ADRs 0001–0006, `scale.md`, `diagrams.md` (and the published "Address Architecture" artifact,
which is the same seven plates), `database.md`, `docs/project/purpose.md` and `model.md`,
`docs/behavioural_examples.md`, `docs/neon/behaviour-examples.md`, the agents and places stage plans,
and the code those documents describe (`agents`, `places`, `thinking` modules, `worker.js`,
`hooks.server.ts`, `wrangler.jsonc`).

The target is the last line of the behavioural examples: **10M users and 150M agents**, on Cloudflare
until a limit forces otherwise. Limits and prices were re-read from Cloudflare's documentation on
2026-12-09; anything I estimated instead of reading is marked as an estimate.

## Verdict

The direction is right and I would not change it: one Durable Object per agent and per place, four
planes, pointers instead of copies, push instead of poll, delivery that never thinks, projections
behind ports. ADR 0006 correctly identifies reads as the dominant pattern.

The problem is the distance between the ADRs and the build. Almost everything that makes the design
scale is still dashed on the diagrams, and three things the ADRs assume are not true in the code
today. Separately, the cost model has two holes, and both are larger than the costs it does count.

In order of how expensive each becomes to fix later:

1. **An agent's home does not know who owns it.** The D1 listing is the only record of ownership, so
   the directory is not a rebuildable index, whatever ADR 0004 says. (Finding 1)
2. **Every agent path reads D1 today.** `scale.md` rule 10 is unbuilt, and D1 fails on throughput
   long before it fails on size. (Finding 2)
3. **Fan-out into subscribers' inboxes is the largest bill in the system**, larger than all reads.
   Subscriptions should deliver a version bump, never a copy. (Finding 3)
4. **Rows written per arrival is the second largest bill.** It is cheap to halve now and costly to
   halve once millions of homes hold the schema. (Finding 4)
5. **The world-read cost model omits the KV head read**, which costs about ten times the R2 reads it
   counts. (Finding 5)
6. **Per-organisation objects repeat the single-writer problem** the directory is being moved to
   escape. (Finding 6)

Jurisdiction, erasure, and the Worker split (Findings 9–11) are cheap to reserve now and close to
impossible to retrofit.

## Status after ADR 0007

ADR 0007 (committed after this review) replaced handles with a 26-character id and made mail
addresses issued by the agent, routed through KV (`MAIL_ROUTES`). Re-checked against the code at
`e4bc274`:

| Finding                      | Status               | What changed                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Owner in the home         | Open                 | `profile` now holds `agent_id, name, purpose, discoverable, version`; `handle` is dropped. Still no organisation. ADR 0006 §1 now says "the agent's own home checks ownership"; the code does not.                                                                                                                                                                                                              |
| 2. D1 on every agent path    | Open, smaller        | The handle pointer is no longer needed: URLs carry the id, and mail resolves `addr:<local part>` in KV, then asks the home whether the address admits the sender before any write. But every path still reads D1 next (`findInOrganisation` for chat, inbox, trail, hook rotation, addresses; `findById` for email, webhook, voice), and email still calls `listMembers`. `scale.md` rule 10 says the opposite. |
| 2. Unborn stores nothing     | Risk reduced         | Ids carry 80 random bits and mail goes through issued routes, so a guessed address never reaches a home. `AgentHome` still migrates on any touch, and `ThinkingLedger` is still created by opening the thinking page. Keep the rule; it is no longer urgent.                                                                                                                                                    |
| 3. Version bumps, not copies | Open, needs an ADR   | Drafted as [ADR 0008](decisions/0008-subscriptions-deliver-a-version-not-a-copy.md) (Proposed).                                                                                                                                                                                                                                                                                                                 |
| 4. Rows per arrival          | Open, slightly worse | Mail now also writes a `via` edge to the issued address (row + index). Birth writes the owner's address row and a `grant` receipt. Not re-measured.                                                                                                                                                                                                                                                             |
| 5. KV head reads             | Open (unbuilt)       | Cost table in ADR 0006 corrected.                                                                                                                                                                                                                                                                                                                                                                               |
| 6. Per-organisation objects  | Open                 | `ThinkingRollup` unchanged. The 5-per-account cap is still unbuilt.                                                                                                                                                                                                                                                                                                                                             |
| 7. Turns queue by shard      | Open (unbuilt)       | Chat still answers with a placeholder; no Queue exists yet.                                                                                                                                                                                                                                                                                                                                                     |
| 8. Chat polls through D1     | Open                 | `agent-chat.svelte` still polls at 1 s / 5 s. The Expo client already expects `GET /api/agents/<id>/live`, which is not built.                                                                                                                                                                                                                                                                                  |
| 9. Jurisdiction              | Open, cheaper        | One fewer place to record it: there is no handle pointer. Record it in the listing and in each `MAIL_ROUTES` entry, and derive stubs through one function (today `idFromName` in three adapters).                                                                                                                                                                                                               |
| 10. Archive and erasure      | Open                 | Unchanged.                                                                                                                                                                                                                                                                                                                                                                                                      |
| 11. One Worker               | Open                 | Unchanged; `workers/auth-rate-limiter` still hosts every object in development.                                                                                                                                                                                                                                                                                                                                 |
| 12. Meters                   | Open                 | `head_sampling_rate` still unset.                                                                                                                                                                                                                                                                                                                                                                               |

## Where D1 actually breaks

Verified: 10 GB per database, not raisable; single-threaded, so about 1,000 queries a second at 1 ms
each, per instance (the primary and each replica independently); writes only on the primary;
50 MB maximum result (enforced since 2026-11-04); 100,000 databases included per account.

| What                         | Breaks at                                         | Why                                                                                                                                                                                          |
| ---------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent inbound paths, by rate | Roughly 1,000–3,000 arrivals a second             | Each chat send, poll, webhook, and email does at least one D1 read (Finding 2). At 150M agents and 20 arrivals a day each, the platform sees about 35,000 a second. This wall arrives first. |
| The directory, by size       | 10–20M agents (`scale.md`'s 0.5–1 KB per listing) | The target needs 75–150 GB. At 15 agents a user that is about 1M users, a tenth of the goal.                                                                                                 |
| Auth, by size                | Near 10M people (estimate: 1–1.5 KB a person)     | User, identity, personal organisation, member, and their indexes. `scale.md` says "watch it"; the stated goal is the point at which it fails.                                                |
| Everything else in the file  | Unbounded                                         | `base_webhook_delivery` keeps raw payloads and `base_integration_execution` is append-only, both in the same 10 GB as auth and the directory. Neither has retention.                         |
| Writes from far away         | Not a limit, a tax: about 230 ms from Australia   | Measured in the places plan. Fine for birth; wrong for anything per message.                                                                                                                 |

D1 is the right store for people, billing, and integrations. It should hold nothing whose row count
scales with agents, and nothing an agent's request path reads. Auth is the one case where staying on
Cloudflare may stop being worth it: Better Auth does not shard, so the exit is Postgres through
Hyperdrive, and the trigger should be written down now (I would use 3 GB of auth tables).

## Findings

### 1. The home does not know its owner, so the directory is not rebuildable

`profile` in `AgentStore` holds `agent_id, handle, name, purpose, version, born_at`; `HomeBirth`
carries no organisation. `PlaceStore` likewise holds visibility but not the owning organisation.
Ownership exists only in `agent_listing.organization_id` and `place_listing.organization_id`.

Consequences:

- ADR 0004 §2 calls the directory "Index (rebuildable)". It is the source of truth for ownership, and
  the only enumeration of homes. Lose or corrupt it and homes are unreachable and unowned.
- ADR 0006 §1 says "the agent's own home checks ownership". It cannot.
- Moving the directory out of D1 (the `scale.md` way out) needs this first.

Fix now, while few homes exist: write `organization_id` and `born_by` into the home at birth, with a
receipt; have every owner-scoped RPC pass the caller's organisation and let the home refuse a
mismatch; backfill existing homes from D1 once. Same for places. A later ownership transfer is then a
receipt in the home, projected outward like any profile change.

### 2. Every agent path reads D1 today

| Path                               | D1 reads per call                                   |
| ---------------------------------- | --------------------------------------------------- |
| Chat send, chat poll, inbox, trail | `findInOrganisation` (`open-home.ts`)               |
| Webhook                            | `findByHandle` (`receive-hook.ts`)                  |
| Email                              | `findByHandle` plus `listMembers` for every message |
| Acting in a place as an agent      | `agents.find` (`composition/actor.ts`)              |
| Any place read                     | The place listing, for slug and visibility          |
| Profile amendment                  | A D1 write from inside the home's alarm             |

Build the pointer before anything else in ADR 0006, because every later stage adds callers:

- ~~`handle:<h>` → `{ agentId, orgId, jurisdiction }` in KV, written at birth.~~ Superseded by
  ADR 0007: URLs carry the id, and mail resolves `addr:<local part>` → `{ agentId, addressId }`.
  What remains is to stop reading D1 after that: the owner check belongs in the home (Finding 1),
  so `findInOrganisation` and `findById` drop off the request path. The lag still matters: KV can
  take up to 60 s to show a just-issued address and caches misses, so mail sent at once to a new
  address can bounce. Decide whether that is acceptable or needs a fallback (not verified: whether
  an Email Worker can answer with a temporary failure so the sender retries).
- Owner addresses for the email trust rule live in the home (pushed on membership change), read only
  when DMARC has already passed. Today `listMembers` runs for every message, including spam.
- **Add a rule to `scale.md`: an object that was never born stores nothing.** `AgentHome`'s
  constructor runs `migrate()` on any touch. That is safe only while homes are named by a random id
  reachable through the directory. Once anything is addressed by handle (the claim object, or mail to
  guessed addresses), every probe would create about twenty tables and index trees and bill the rows.
  `ThinkingLedger` has the same shape: opening the thinking page creates a ledger.

One KV read per arrival costs $0.50 per million, about $1,500 a day at the illustrative load below.
That is 4% of what the arrival's row writes cost, so the pointer is not where to optimise.

### 3. Subscriptions must deliver a version bump, never an inbox copy

This is the finding I would most like reflected in an ADR. The behavioural examples make groups,
pub/sub, forums, and hierarchies central, and `docs/neon/behaviour-examples.md` says a group post
"fans out through a Queue to each member's inbox". ADR 0006 §2 says agents hold pointers, not copies,
but §4 leaves open what a pushed change does on arrival.

Per million deliveries (unit prices in Finding 4):

| What lands in the subscriber's home                     | Cost per million | One post to 1M subscribers |
| ------------------------------------------------------- | ---------------- | -------------------------- |
| An inbox item (queue 3 ops + DO request + 10–19 rows)   | $11–20           | $11–20                     |
| A version bump (queue + DO request + 1 row upsert)      | $2.35            | $2.35                      |
| Nothing until the agent next wakes and compares cursors | $0               | $0                         |

At 150M agents with five subscriptions each seeing twenty posts a day, inbox copies cost on the order
of $200,000 a day. Nothing else in the design comes close.

Recommendation:

- A subscription is a row in the home: `(address, seen_version, head_version, wake_policy)`. A
  notification upserts `head_version`. It writes no item, no receipt, no FTS entry.
- Notifications coalesce per subscriber per window. Ten posts in a minute are one bump.
- Content is pulled through `World.read` when the agent actually wakes and decides to look. A place
  stays the single copy of its posts, which is what "pointers, not copies" already requires.
- Only what is addressed to the agent (direct messages, mentions, mail) becomes an inbox item.
- A sleeping agent needs no push at all: on its next wake it compares cursors. Push only to
  subscriptions whose wake policy says the change should wake it.
- Queues carry 5,000 messages a second per queue (verified), so one queue takes 200 seconds to reach
  1M subscribers and the whole platform needs many. Name queues by shard from the first one.

### 4. Rows written per arrival: halve it before the schema is everywhere

Unit prices, per million: Durable Object request $0.15; row written $1.00; row read $0.001; 128 MB
object awake for one second $1.60; KV read $0.50, write $5.00; R2 read $0.36, write $4.50; Queue
delivery (three operations) $1.20. Requests, duration, KV, and Queues were re-read today; the row and
R2 prices are the ones ADR 0004 and ADR 0006 already record.

The stage 3 plan measured 10–19 rows per arrival. At an illustrative 150M agents × 20 arrivals a
day, that is about $42,000 a day in row writes against $450 in requests. Rows are 99% of the cost of
receiving anything. Lazy per-home migration means changing an index later re-bills rows in every home
that wakes, so the cheap moment is now.

Candidates, from `inbox-schema.ts` (measure each; these are by construction, not measured):

| Change                                                                                                        | Saves per arrival |
| ------------------------------------------------------------------------------------------------------------- | ----------------- |
| Derive `item.id` from `(external_id, author)` so the primary key is the redelivery key                        | 1–2               |
| Fold the arrival receipt into the item row; expose receipts for arrivals as a view                            | 2–3               |
| Chat turns by watermark, as the interpret seam already does, instead of an outbox insert + delete             | 2                 |
| Touch an entity only on first sight (a read costs a thousandth of a write); drop `items`/`last_seen` counters | 1–4               |
| Skip the entity upsert for locales; answer `mentions` from FTS                                                | 1–3               |

Chat at 14 rows should reach about 7. Folding the receipt changes `model.md` (Item has Receipt, 1:1),
so it is a product-model decision, not only an optimisation.

### 5. World reads: the KV head pointer is the bill, and the hit rate is assumed

ADR 0006's cost table prices 3 × 10⁹ file reads a day at 95% cache hits as $54 of R2 reads. Each of
the 10⁹ queries also reads a KV head pointer: $500 a day, ten times the number shown. At 150M agents
it is $7,500 a day against $810.

- The version should arrive with the notification or already sit in the breadcrumb, so most reads
  need no head lookup at all.
- Where a head is needed, read a per-shard manifest from R2 through the Cache API with a 30–60 s
  lifetime. That is the same staleness KV gives, and a cache hit is free.
- The Cache API is per data centre and not tiered. 95% is plausible for popular resources and wrong
  for the long tail. Measure it per address before sizing anything on it.
- Cache search result pages by `(normalised query, index version)`. Many agents ask the same thing.
- Places are append-only and keyset-paged, so a full page of a thread never changes again. Publish
  sealed pages as immutable objects and serve only the tail from the `PlaceHome`. That removes the
  1,000 requests a second per object ceiling from popular public places without new machinery.
- **ADR 0005 meets ADR 0006 here.** Everything read from the world is `content` and gets screened.
  Screening per agent per read multiplies a Workers AI call by the read volume. For shared resources,
  screen once per version and publish the verdict beside it, keyed by content hash and labelled as
  platform-derived. Private content is still screened per agent.

Search is the largest unbuilt piece and the one most likely to become the first non-Cloudflare
component. Keep it behind `World.search` as planned. Before building compaction and manifests, test
Cloudflare AI Search's full-text mode against a few million listings; I saw that it exists and bills
full-text queries, and did not verify its limits.

### 6. Per-organisation objects are the next single writer

`ThinkingRollup` is one object per organisation holding a row per agent per day for 400 days, and
every agent's ledger reports to it. The planned organisation object (agents, members, invitations,
and ADR 0006 §7's entity → agents index) has the same shape. An object holds 10 GB and takes about
1,000 requests a second (verified).

"Run a business by birthing agents" and "a school with years, courses, subjects" mean some
organisations will hold 10⁴–10⁶ agents. At 100,000 agents the rollup is roughly 3 GB (estimate) and
its report rate can pass 1,000 a second during a busy minute. The entity index is unbounded by
design.

Choose one, in the domain, now:

- a named rule, `maxAgentsPerOrganisation`, sized so one object is always enough (I would say
  10,000); or
- organisation-scoped objects named with a shard from day one (`org:<id>/agents/<shard>`), with the
  shard count held in the organisation's root object and starting at 1.

I recommend the second. It costs one function today and avoids a data move later. Per-organisation
usage reporting could also go to Workers Analytics Engine instead of a rollup object, which removes
the writer entirely.

The "5 per account" cap belongs here too. It is not built. `count(*)` is banned (`DB002`), and no
index covers `born_by_user_id`. Count per organisation with `LIMIT 6` on the existing index now, and
make it a counter in the organisation object when the directory moves.

### 7. Turns: one queue thinks about 100 times a second

Verified: 250 concurrent consumer invocations per queue; 6 simultaneous outgoing connections per
invocation; 5,000 messages a second per queue; 15 minutes of wall time per consumer invocation.

With a 15 s model call, one queue completes about 250 × 6 ÷ 15 = 100 turns a second, 8.6M a day. At
150M agents thinking ten times a day that is about 175 queues. The account allows 10,000, so this is
a naming decision, not a limit: the `Turns` adapter should choose the queue by `hash(agentId) % n`
from its first version, with `n = 1`, and the consumer's batch size should be 6 or fewer.

The queue path costs about $1.50 per million turns; awaiting the model inside the home costs about
$24 per million in duration. Keep the queue. Keep model calls and web fetches out of every Durable
Object, as ADR 0004 says.

Workflows create 300 instances a second per account (verified), which is 26M a day. They cannot be
the executor for every turn at this scale. Use them only for long, multi-step goals.

Proactive agents and the sleep/wake cycle: a wake is a request plus any rows it writes. Evaluate
"am I asleep?" when something else wakes the home. Do not schedule alarms for sleep and wake
transitions; 150M agents with two transitions a day is 300M alarms a day that do nothing. Set an
alarm only for the next thing the agent must do.

### 8. Chat polls every 1–5 seconds through D1

`agent-chat.svelte` polls at 1 s while awaiting a reply and 5 s when idle. Each poll is a Worker
request, an auth resolution, a D1 read, and a Durable Object request. An idle home between polls is
not billed for duration, so the cost is requests: about a cent a day for each open chat. The problem
is rate. 100,000 open chats are 20,000 D1 reads a second.

The WebSocket is already planned. Build it with the Hibernation API (a hibernated socket costs
nothing while silent; an accepted non-hibernating socket bills duration for as long as it is open)
and before the Expo app has real users. Until then the poll must not touch D1 (Finding 2).

### 9. Jurisdiction is fixed at creation

Verified: `namespace.jurisdiction('eu' | 'us' | 'fedramp')` creates a sub-namespace; the same name in
a different jurisdiction is a different object; an object's jurisdiction cannot change. KV namespaces
and D1 databases also take a jurisdiction at creation.

An agent's home is its owner's private history, and "an independent source of me" makes it personal
data by design. If EU residency is ever required, the home must have been created in the EU
sub-namespace. So decide the jurisdiction at birth, store it in the listing and in each
`MAIL_ROUTES` entry (ADR 0007 removed the handle pointer this originally named), and derive every
stub through one function that takes it. Today that function is
`namespace.idFromName(agentId)` in two adapters. Defaulting everything to "none" is fine; having
nowhere to record the choice is not.

### 10. The archive carries the reversibility argument and does not exist

ADR 0004 justifies every deferred choice with "projections can be rebuilt from the archive". Nothing
streams receipts yet, so every receipt written today will need a backfill that walks every home,
which needs the directory (Finding 1).

- Start the receipt stream early. It is the same outbox pattern the home already has. Cloudflare
  renamed Pipelines to **Basin Pipelines** (GA 2026-10-01): 1 GB a second per stream, 5 MB per
  request, 20 streams per account (verified). Throughput is not a concern.
- Decide erasure before the first byte is archived. "Retiring an agent" is still `assumed` in
  `model.md`. Deleting a home and its R2 prefix is easy; removing one agent from an append-only
  Iceberg table is not. Either partition so an agent's data can be dropped, or encrypt each agent's
  rows with a per-agent key and delete the key.
- A home holds 10 GB and the requirement is "recall everything". Give the home a storage budget as a
  named rule, have it watch its own size, and plan to move old item bodies to R2 while keeping the
  graph and index. A busy business agent could reach the cap within a few years (estimate).

### 11. One Worker hosts the app and every object

`worker.js` exports the SvelteKit app, all five Durable Object classes, and the email handler. Every
UI deploy restarts every active object and, once sockets exist, drops every connection. Objects also
load the whole application bundle to start.

Split a `runtime` Worker (object classes, queue consumers, the email handler) from the app Worker,
which binds to it by `script_name`. Development already runs this way. Wrangler's
`transferred_classes` migration can move classes later (not verified in this review), but it is
simpler before there is data.

### 12. "Built when measured" has no meter

ADR 0006 defers segments, compaction, and sharded fan-out until reads are measured, and `purpose.md`
makes that a decision filter. Nothing measures them. Add counters at the seams that already exist:
rows written per arrival (the store already sums `rowsWritten` in tests), reads and cache hits per
address at the `World` port, fan-out width per publish, home size on wake. Workers Analytics Engine
suits this. Each ceiling in `scale.md` should then name the number that triggers its way out.

Also set `head_sampling_rate` in `wrangler.jsonc`. Invocation logs and traces are on at 100%, and
both are billed per event.

### Smaller points

- **Outbound email.** Cloudflare Email Service is transactional only, with an account-wide daily
  quota that grows with reputation (verified). 150M agents share one reputation, and an agent writing
  to a stranger is arguably not transactional. Add outbound email to "where Cloudflare doesn't cut
  it", with a per-agent send budget either way.
- **Quarantine must be cheaper than delivery.** The inbound policy stores and counts unknown senders.
  Run the policy check (one indexed read) before any write, and give a quarantined item one or two
  rows and no FTS, entities, or R2 objects. Open addresses attract more spam than mail.
- **Cause chains across homes.** ADR 0005 rule 5 traces an action to an instruction root. Between
  agents that root is in another home. Carry `(root address, depth, root trust)` on the message so no
  home calls another to check, and treat another owner's instruction as content unless the receiver's
  policy allow-lists the sender.
- **Phone numbers.** One number per agent does not scale in cost or supply. Assume shared numbers
  routed by an issued extension or code, the phone equivalent of an ADR 0007 issued address.
- **Agent bearer tokens**, when they come, should verify without a lookup: signed, carrying agent,
  organisation, and jurisdiction.

## The behavioural examples against the architecture

| Example                                 | Holds?                | What it needs from this review                                                 |
| --------------------------------------- | --------------------- | ------------------------------------------------------------------------------ |
| Birth an agent; 5 per account           | Built; cap missing    | Cap without `count(*)` (Finding 6); owner in the home (1)                      |
| Email, webhook, call, WhatsApp an agent | Email and hook built  | Off D1 (2); phone and WhatsApp are providers, as the Neon document says        |
| Reach any agent by address              | Design holds          | Issued address routes (built, ADR 0007); KV lag on new addresses (2)           |
| Spam filters, outside and inside        | Design holds          | Policy before writes; coarse limits on the Workers rate-limit binding          |
| Agents talk to agents                   | Design holds          | Root trust carried on the message                                              |
| Hierarchies                             | Conflict in documents | Links live with their source and publish in its version; see corrections below |
| Web and research tools                  | Design holds          | Shared page cache as ADR 0006 §6; shared screening verdicts (5)                |
| Directory of the planet, searchable     | Largest gap           | Search behind `World.search`; likely first non-Cloudflare piece (5)            |
| Groups with pub/sub                     | Design needs a change | Version bumps, not copies (3); sharded queues                                  |
| Proactive agents; sleep/wake            | Design holds          | No transition alarms (7)                                                       |
| Personality                             | Trivial               | Constitution fields                                                            |
| Third-party comms                       | Design holds          | `integrations` providers                                                       |
| Vendor-independent "me" over MCP        | Design holds          | Jurisdiction and erasure decided first (9, 10)                                 |
| This world hosts things                 | Deferred              | Workers for Platforms later                                                    |
| Ask another person's agent; connections | Conflict in documents | Matching by vectors contradicts ADR 0006; see corrections below                |
| Run a business with agents              | Design needs a change | Large organisations (6)                                                        |
| 10M users, 150M agents                  | Not yet               | Findings 1–7                                                                   |

## Limits to watch

| Limit (verified 2026-12-09)                                           | Where it bites                       | Way out                                     |
| --------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------- |
| D1: 10 GB, about 1,000 queries a second per instance                  | Directory, auth, inbound lookups     | Findings 1, 2; Postgres for auth past 3 GB  |
| Durable Object: 10 GB, about 1,000 requests a second                  | Popular places; organisation objects | Sealed pages (5); shards (6)                |
| Durable Object rows written: $1.00 per million                        | Every arrival and every fan-out      | Findings 3, 4                               |
| KV: $0.50 per million reads; 1 write a second per key; up to 60 s lag | Head pointers; just-issued addresses | Cached manifests (5); a decision on lag (2) |
| Queues: 5,000 messages a second, 250 consumers, 128 KB a message      | Fan-out and turns                    | Queues named by shard (3, 7)                |
| Worker: 6 simultaneous outgoing connections; 10,000 subrequests       | Model calls per batch; scatter reads | Batch size ≤ 6                              |
| Workflows: 300 creations a second per account                         | Turns                                | Long goals only                             |
| Cache API: per data centre, not tiered                                | Long-tail world reads                | Measure the hit rate                        |
| Email Service: account-wide quota, transactional only                 | Agents sending mail                  | Per-agent budget; a provider if needed      |
| Jurisdiction: fixed at creation                                       | Homes, KV, D1                        | Record it at birth (9)                      |

## Suggested order

1. Owner in the home, with a backfill (Finding 1).
2. D1 off every agent path, which step 1 makes possible; "unborn stores nothing" (2). The handle
   pointer is gone (ADR 0007).
3. Row diet, measured, before more homes exist (4).
4. Jurisdiction recorded at birth; one function derives every stub (9).
5. Split the runtime Worker (11).
6. Turns queue named by shard; hibernating chat socket (7, 8).
7. Counters at the seams (12).
8. Subscriptions as version bumps; sealed place pages; the `World` port's plain adapter (3, 5).
9. Receipt stream to Basin, after the erasure decision (10).
10. Organisation shards before the first large organisation (6).

Steps 1–5 are small and none depends on a product decision. Step 8 is the one that needs an ADR
(drafted as ADR 0008). The execution plan that sequences these with the product stages is
`features/agents/NEXT.md`.

## Corrections to existing documents

| Document                          | Says                                                           | Should say                                                                              | Applied                                      |
| --------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------- |
| ADR 0004 §2                       | Directory is "Index (rebuildable)"                             | True only after Finding 1                                                               | Yes, noted                                   |
| ADR 0004 context                  | "1,000,000 databases per account, $0.10 each above 100,000"    | Docs state 100,000 included and $0.10 each above; I found no 1,000,000 figure           | Yes                                          |
| ADR 0004, ADR 0006, `model.md`    | "Pipelines", "R2 SQL"                                          | Basin Pipelines, Basin SQL, Basin Catalog (renamed, GA 2026-10-01)                      | Yes (`model.md` had no mention)              |
| ADR 0006 cost table               | $54 a day for reads                                            | Add KV head reads, about $500 a day at the same load (Finding 5)                        | Yes                                          |
| ADR 0006 cost table               | Row stores cost $10,000 a day, from scanning 1M rows per agent | An indexed lookup reads tens of rows. The real argument against D1 is queries a second  | Yes                                          |
| ADR 0006 §1, `scale.md` rule 10   | "No agent read path touches D1"; "the home checks ownership"   | Not true in the code yet (status table above)                                           | Yes, recorded as a broken rule in `scale.md` |
| ADR 0006 §4                       | "a Queue fans it out to subscribers' homes"                    | State that what arrives is a version bump, not an item (Finding 3)                      | Pointer to ADR 0008 (Proposed)               |
| `docs/neon/behaviour-examples.md` | Hierarchy links "held in a D1 edge table"                      | Links live with their source; ADR 0006 already removed the D1 edge table                | Yes                                          |
| `docs/neon/behaviour-examples.md` | Matching is "vector similarity between listings"               | Contradicts ADR 0006 §7. Decide: topic-graph match, or the measured vector exception    | Flagged; decision open                       |
| `docs/neon/behaviour-examples.md` | Group posts fan out "to each member's inbox"                   | Finding 3                                                                               | Yes, pending ADR 0008                        |
| `docs/neon/behaviour-examples.md` | `agent:<handle>`, `<handle>@<agent-domain>`, claimed in D1     | Ids and issued addresses (ADR 0007)                                                     | Yes                                          |
| `scale.md` ceilings               | Auth tables: "Watch it"                                        | Name the trigger and the exit                                                           | Yes                                          |
| `scale.md` rules                  | —                                                              | Add: an object never born stores nothing; a subscription delivers a version, not a copy | First yes; second waits on ADR 0008          |

## What I did not verify

- Sizes per row and per home are estimates from the schemas, not measurements.
- Arrival volumes (20 a day per agent, five subscriptions, ten turns) are illustrative. The unit
  prices are verified; multiply them by your own numbers.
- Cloudflare AI Search limits, Workers Logs pricing, the Workers rate-limit binding's guarantees, and
  `transferred_classes` behaviour were not checked.
- No code was run and nothing was measured for this review. The row-diet savings in Finding 4 are
  counted from the schema and need the same `rowsWritten` measurement the stage 3 plan used.
