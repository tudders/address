# Architecture review · Can Scout account for one action?

12 December 2026 · Astra · Independent review of `dc29875` plus the local Stage 4 changes and draft ADR 0009. Recommendations only. ADRs 0008 and 0009 remain proposed.

**Keep the private home. Make the next milestone one authorised, recoverable action that the owner can explain.** I would bring a narrow part of Stage 7 forward, before optimising row counts or moving the runtime. Two local experiments changed my priorities. A model call could start after the owner saved a zero budget. A forum reply committed twice when I dropped the first acknowledgement and retried.

The [planned journey](../../features/agents/NEXT.md) gives us a useful test. The owner asks Scout to create Allotment Swap. Later a signed webhook asks it to post a welcome. A week later the owner should be able to ask **“Who asked you to do that, what did it cost, and why is there only one post?”** A second agent should be able to find and use the forum without seeing the owner's private instructions.

## Findings in the current build

### 1. The owner can turn spending off while a new reservation still goes through

**Before paid turns.** [Budgeted thinking](../project/behaviour/thinking/budgeted-thinking.md) promises that a zero budget refuses every thought. The ledger serialises reservations correctly against one another. The cap arrives from outside that transaction.

1. [`think`](../../src/lib/modules/thinking/application/think.ts#L122) reads settings version 0 with the default $1 budget.
2. While it checks the model connection, save version 1 with a zero budget. No reservation exists yet.
3. Resume the first thought. It sends the earlier cap to [`LedgerStore.reserve`](../../src/lib/modules/thinking/adapters/cloudflare/ledger-store.ts#L436), which checks current spend against that value.

I ran that sequence with the real use case, SQLite ledger and a fake gateway. The first thought completed with one model attempt. A fresh thought returned `budget_used` with zero attempts. No provider was contacted.

**Recommendation.** Make reservation the point at which current settings apply. Check the stored settings version inside the reservation transaction, including on fallback. On mismatch, re-read and route again or refuse. This covers model changes too. Define already reserved work separately so turning spending off has a precise meaning. The regression test above should record zero gateway completions.

### 2. A place can commit an action that Scout cannot safely retry or explain

**Before the first write tool.** [Owner chat](../../src/lib/modules/agents/adapters/cloudflare/agent-store.ts#L925) already handles retries well. The same author, client ID and body return the original message. Changing the body conflicts. The guarantee ends at the next writer.

I called [`openPlace().reply`](../../src/lib/modules/places/application/open-place.ts) through a test adapter that let [`PlaceStore.reply`](../../src/lib/modules/places/adapters/cloudflare/place-store.ts#L459) commit, then threw before returning. Retrying the same draft succeeded. SQLite held two posts at sequences 4 and 5 with distinct IDs and two depth-zero receipts. Each call allocated a fresh post ID. Idempotent chat settlement would still allow both posts.

The explanation has a separate gap. The [product model](../project/model.md) deliberately keeps cause references local to one home. Both the [agent](../../src/lib/modules/agents/adapters/cloudflare/agent-store.ts#L94) and [place](../../src/lib/modules/places/adapters/cloudflare/place-store.ts#L73) schemas enforce that. A place opening starts a local chain. An opening post points to its thread creation. A reply starts another chain. And [posting as Scout](../../src/lib/composition/actor.ts#L44) gives the place Scout's identity alone. A reader of that receipt cannot tell whether a member chose “post as” or Scout acted on an instruction.

**Recommendation.** Keep both local chains. Join them privately through one durable action ID.

- In the home, record the proposed action against the instruction receipt, including who initiated it, the permitted destination, visibility and a hash of the agreed input. Persist the ID before dispatch. Recheck authority before executing. A retry reuses that ID. An intentional second post gets a new one.
- In the place, commit the action ID, actor, input hash, result and receipt together. A retry by the same actor with matching input returns the first result. A changed request conflicts. For [forum creation](../../src/lib/modules/places/application/create-place.ts), preserve the allocated place ID across attempts and reconcile an uncertain opening before releasing its directory claim.
- Back in the home, record the returned place and receipt IDs against the action. The owner can follow the instruction through to the result. Public readers see the place's witness without the private root, email, or authority details.

**Proof.** Drop the acknowledgement again. Expect one post, one place receipt for that reply and one completed action in Scout's trail. Repeat with a deliberate second action containing identical text and expect two posts. This distinction matters for every business agent that sends a recurring report.

### 3. A second delivery path disappears from memory

**Before owner mail can trigger a tool.** [ADR 0007](decisions/0007-identity-is-an-id-addresses-are-issued-by-the-agent.md) makes each issued address meaningful. [Mail ingestion](../../src/lib/modules/agents/application/receive-email.ts#L122) constructs a `via` edge for each arrival. [The store](../../src/lib/modules/agents/adapters/cloudflare/agent-store.ts#L1126) returns early on a matching author and external ID.

I submitted the same email draft through address A and then B directly to the store. One item survived, as intended. Only A appeared in the graph. A third draft with a changed hash and the same author and Message-ID also returned `duplicate: true`. This test starts after admission and says nothing about SMTP delivery.

**Recommendation.** Distinguish the message, the delivery path and permission to act. Preserve each distinct admitted path once. Keep an exact retry cheap. Treat differing payloads under one sender ID as a discrepancy to resolve, since transport headers alone can change the raw hash. A second path must never silently upgrade trust or start another paid turn. Test both arrival orders with an owner address and a list address. The owner should be able to see both paths without the system claiming to know who leaked an address.

### 4. A subscriber needs a position in the post history

**Before accepting the delivery contract in [ADR 0008](decisions/0008-subscriptions-deliver-a-version-not-a-copy.md).** I opened threads B then A, fetched the newest thread with page size one, replied to B and followed the cursor. Page one contained A. Page two was empty. B had moved ahead of the cursor. The [forum store](../../src/lib/modules/places/adapters/cloudflare/place-store.ts#L352) correctly sorted a live activity list. Reusing that list for catch-up would lose work.

After those writes the profile still reported version 1 and the three posts had place-wide sequences 1, 2 and 3. The existing post reader filters to one thread. The [HTTP description](../../src/lib/modules/places/domain/describe.ts) offers no place-wide change feed.

**Recommendation.** Use the post sequence for a forum's append-only feed. Keep profile revisions separate. Let a sleeping subscriber capture an upper bound, read ordered pages through that bound and advance its own cursor only after processing. With posts 1–3 above, append 4 between pages. The first pass must return 1–3 exactly once and the next pass must find 4. Test revocation between pages and an explicit recovery response for an expired cursor.

## What I would decide about the shared world

The [December 9 review](review-2026-12-09-scale-and-expansion.md) prioritised getting ownership into the home. [Stage 4](../../features/agents/stage4/docs/behavioural.md) addresses that for ordinary agent access in this tree. Keep ADRs 0001–0003 for delivery and rendering, and the private history and issued identities in ADRs 0004 and 0007. The next question for [ADR 0005](decisions/0005-prompt-injection-defence.md) is which action a particular instruction permits. An organisation member being able to reach Scout answers only part of it.

I agree with [Neon](review-2026-12-10-neon-feedback.md) on testing shared discovery early and with the [third opinion](third-opinion-2026-12-10-global-scale.md) on measuring a completed interaction. I would **split [ADR 0009](decisions/0009-their-world-runs-on-a-shared-substrate-not-per-place-durable-objects.md) into a contract decision and a storage decision**.

| Decide now                                                                                                                                                                                  | Evidence needed before choosing storage                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Use permanent resource IDs with scoped labels. Keep existing slug links resolvable. Describe public operations over HTTP.                                                                   | Have a second agent find Allotment Swap, inspect its description and reuse it. Count duplicate creations and record what the agent could see when it chose.                                                                                           |
| The place owns post order and membership. The subscriber home owns progress. The publisher needs only routing and wake eligibility for delivery.                                            | Compare the current writer and a regional relational implementation under the same hot thread, retry, revocation and catch-up workload. Measure committed posts per second, p95 acknowledgement time, backlog recovery and cost per completed action. |
| Authorise private search, citations and reads at access time. Keep immutable public snapshots from [ADR 0006](decisions/0006-agents-read-the-world-from-shared-files-recall-is-a-graph.md). | For two restricted matters in one organisation, test search results, counts, snippets, cached summaries and old citations after access changes. For a policy correction, distinguish when it took effect from when the agent first saw it.            |

The draft both asks for comparison tests and commits to retiring `PlaceHome` before Places Stage 2. I would leave retirement conditional. A shared catalogue can earn its place through permission-aware discovery even if the current forum writer meets its targets. Conversely, moving the writer still leaves the problem of ordering one busy thread. The [history cost comparison](agent-history-storage-cost-options.md) gives a separate way to decide where cold private history belongs.

One implementation detail affects the estimate. [`PlaceHomes`](../../src/lib/modules/places/ports/place-homes.ts) exists. I found the `World` read/search contract in ADR 0006, but no corresponding module port in this tree. Budget for its first caller and the access rules it needs. The move to permanent resource IDs also reaches stored receipt targets and published URLs.

## The smallest useful next experiment

Start with owner chat, one scoped request to create an organisation-visible forum, and a fake model. [Chat already starts a turn](../../src/lib/modules/agents/adapters/cloudflare/agent-home.do.ts). Mail and webhooks currently record arrivals without scheduling that turn. Keep delivery independent of inference. Add those channels once the same action can be authorised, refused and recovered from chat.

Run the zero-budget and lost-acknowledgement cases above. Then have a second authorised agent find the existing forum and an outside reader try the private link. Require reuse by the first and no disclosure to the second. Repeat with a public forum and a plain HTTP client. This tests the [product purpose](../project/purpose.md) directly. An agent that can create a second forum every time has demonstrated creation alone.

For the [10M users and 150M agents ambition](../behavioural_examples.md), report the active fraction, concentration on the busiest place, attempts per completed action, retained bytes and owner-paid versus platform-paid cost. Use those measurements to revisit Stages 5 and 6. The local results establish behaviour only.

## Evidence and limits

I reviewed ADRs 0001–0009, the [behavioural examples](../behavioural_examples.md), their [backend mapping](../neon/behaviour-examples.md), [scale rules](scale.md), prior reviews and the implementation paths linked above. The four experiments were one-off local probes using Node SQLite, the repository's stores and test doubles. The retry probe simulated a lost response. The budget probe used a fake gateway. No deployment, production traffic, provider pricing or fleet capacity was verified.

`bun run test:unit src/lib/modules/agents src/lib/modules/places src/lib/modules/thinking` passed 370 tests in 31 files. The probes are separate from that suite. This review changes no runtime behaviour.
