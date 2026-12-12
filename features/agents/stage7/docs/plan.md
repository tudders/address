# Agents — stage 7 plan

| Field     | Value                                                                                                                                                                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Feature   | `agents`, with `auth` (membership by address) and composition (the consumer, the meters)                                                                                                                                                               |
| Stage     | `stage7`: mail and webhooks instruct                                                                                                                                                                                                                   |
| Owner     | `agents` for the home, issued hooks, arrivals, and the policy; composition for the consumer, the authority re-check, and the meters                                                                                                                    |
| Type      | A second and third way to start the same turn as chat, with no new infrastructure: no binding, no secret, no D1 migration                                                                                                                              |
| Builds on | Stage 9 as built (uncommitted at the time of writing): chat turns by watermark with no `turn` outbox row, the item id as the redelivery key, an async `arrive`, home migration 8, ledger migration 5, and the `report` meter stream                    |
| Decisions | [ADR 0005](../../../../docs/architecture/decisions/0005-prompt-injection-defence.md) (amended again here), [ADR 0007](../../../../docs/architecture/decisions/0007-identity-is-an-id-addresses-are-issued-by-the-agent.md)                             |
| Reviews   | [Astra](../../../../docs/architecture/review-2026-12-12-astra.md) finding 3; [Neon](../../../../docs/architecture/review-2026-12-10-neon-feedback.md) ADR 0005 gap 2 and bug 6; [`scale.md`](../../../../docs/architecture/scale.md) rules 4, 5, 9, 11 |
| Handover  | [`stage7/handover.md`](../handover.md), read with [`stage9/docs/models.md`](../../stage9/docs/models.md): the handover's "Starting a turn" seam predates stage 9                                                                                       |
| Trigger   | Sam approved 31 rows per plain turn and 40 per action, home plus ledger (stage 9, decision 6). Every turn this stage adds stays within it (see "Rows per turn")                                                                                        |

## Outcome

Sam mails Scout's owner address from his own verified mailbox: "Create a forum called Allotment
Swap". Scout creates it once, however often the mail is redelivered, and the reply appears in chat.
An outside system posts a signed delivery to a webhook Sam issued to it, with `instruction` trust
scoped to posting in Allotment Swap. Scout posts the welcome, and the reply appears in chat. Each
action traces back to the mail or the webhook through the same action id as a chat action. The turn
writes no more rows than a chat turn does.

Everything else that arrives is stored and read, and never acts: stranger mail, a `content` webhook,
a second copy of a message arriving by another path, a replayed delivery, and a delivery to a
revoked hook.

## Scope

| #   | Item                         | Module               | What                                                                                                                                                                                                                                                                                                                        |
| --- | ---------------------------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Issued hooks                 | `agents`, routes, UI | Several per agent, each recording `givenTo`, a label, a trust (`content` by default, `instruction` as an opt-in with a scope), a daily turn cap, and its own secret. Issued and revoked one at a time by an admin (`agent: manage`), each with a `grant` or `revoke` receipt. Home migration 9 adds the `hook` table.       |
| 2   | Timestamped signatures       | `agents`             | [Standard Webhooks](https://www.standardwebhooks.com/) v1: `webhook-id`, `webhook-timestamp`, `webhook-signature`, HMAC-SHA256 over `id.timestamp.body`, a five-minute window. `webhook-id` is the redelivery key.                                                                                                          |
| 3   | One home call per webhook    | `agents`             | `AgentHome.receiveHook` checks the hook, the window, and the signature, and stores the item, in one call. The route never sees a secret. Closes Neon bug 6 for webhooks.                                                                                                                                                    |
| 4   | Mail admission inside arrive | `agents`             | `arrive` takes the address and the sender's evidence and runs `admits` again inside its transaction. An address revoked between admission and arrival stores nothing.                                                                                                                                                       |
| 5   | Second delivery path         | `agents`             | The same message (same author, same `Message-ID`) arriving through another of the agent's addresses adds its own `via` edge, and nothing else: no trust change, no turn. Closes Astra finding 3.                                                                                                                            |
| 6   | Arrivals start turns         | `agents`             | An `instruction` arrival (an owner's vouched-for mail, or a delivery to an `instruction` hook under its cap) is stored `delivered`. The turn watermark's arrival pass hands it to the same Queue as chat, as `kind: 'turn'` with the item id. Content arrivals never start a turn.                                          |
| 7   | What the turn reads          | `agents`             | A mail-started turn reads the constitution, the last nine chat messages, and the mail, with any quoted or forwarded part as `content`. A webhook-started turn reads the constitution and the delivery only.                                                                                                                 |
| 8   | Rule 5b for hooks            | `agents`             | A webhook-started turn is always tainted. Its action must be in the hook's scope (tool and place), or it is refused `outside_scope`. The usual taint gates then apply.                                                                                                                                                      |
| 9   | Authority at execution       | composition, `auth`  | The initiator is the root item's author. A member (`user:`) is re-checked by role, a mail sender (`person:`) by verified membership of that address, and a hook (`hook:`) by not being revoked. Each is read from the D1 primary or the home, just before dispatch. Closes the 60-second member-address KV lag for actions. |
| 10  | Replies go to chat           | `agents`, UI         | The reply is a chat message caused by the mail or delivery, with `answering` naming where the instruction came from. The chat shows "Answering your email …" or "Answering webhook …". No outbound mail.                                                                                                                    |
| 11  | Meters                       | composition          | `channel` on `interaction` and `security` points becomes `chat`, `email`, or `webhook`. New `security` gates for arrivals: refused signatures, stale timestamps, revoked hooks, the cap, second paths, and trust not upgraded.                                                                                              |
| 12  | The legacy secret            | `agents`             | Home migration 9 copies an agent's existing secret into a hook with id `legacy`, `givenTo: 'legacy'`, trust `content`, and the old signature scheme, reachable only at the old URL.                                                                                                                                         |

## Decisions

Taken while writing these documents, each with a recommendation, as stage 6 did. Open to Sam before
code starts; the ones that change something already shipped are also under "Needs Sam's OK".

1. **Signature scheme: Standard Webhooks v1.** Recommendation: adopt it as published, not a scheme of
   our own. Senders can use the published libraries, and it answers each requirement in one place:
   - Headers `webhook-id` (1–128 characters), `webhook-timestamp` (Unix seconds), and
     `webhook-signature` (`v1,<base64>`, space-separated when there are several).
   - HMAC-SHA256 over `${webhook-id}.${webhook-timestamp}.${raw body}`, keyed by the bytes of the
     secret after its `whsec_` prefix (32 random bytes, base64).
   - A timestamp more than **five minutes** either side of the home's clock is refused
     `stale_signature`. The route pre-checks the window to save a Durable Object call. The home
     re-checks it against its own clock, and the home's check is the one that counts.
   - `webhook-id` is the redelivery key. The same id with the same bytes is the same item
     (`202 duplicate`). The same id with different bytes is `409 conflict` and stores nothing. That is
     Astra's "discrepancy under one sender id" answered for webhooks.
   - **An exact replay inside the window is answered `202 duplicate`, not refused.** It stores
     nothing and starts nothing. A sender retrying after a lost `202` needs that answer, and an
     attacker gains nothing from it. The handover's case "the same signature twice is refused" is
     met in what matters: nothing stored, no turn. (Deviation from the handover's wording.)
2. **Secrets are stored in the clear in the home's `hook` row, shown once, and never returned
   again.** Hashing is impossible: HMAC verification needs the secret itself. Sealing (as stage 5
   seals agent keys) would need `INTEGRATION_CREDENTIAL_KEY` inside `AgentHome`. Under `bun run dev`
   the home runs in a runtime Worker with no secrets. And sealing protects only against someone who
   can read the object's storage but not the Worker's secrets, which is the same account.
   Recommendation: clear text in the home (as today, and as stage 9 decision 3 judged acceptable),
   returned only in the issue response, with a `sha256` of it as the `grant` receipt's content hash so
   the trail can prove which secret was in force. No rotation in place: issue a new hook, move the
   sender, revoke the old one. Revisit sealing with stage 13's per-agent keys.
3. **The existing secret becomes a `content` hook, not an `instruction` one.** The handover
   recommended keeping it at `instruction`, so that "nothing an owner set up stops working". But from
   stage 7 an `instruction` hook starts paid turns and can act, which no owner has opted into. Today
   the old secret's items are stored and never acted on. As `content` they are still stored and
   still shown. Recommendation: home migration 9 copies the secret into hook `legacy` with trust
   `content` and the old scheme (hex HMAC-SHA256 of the body in `x-webhook-signature`). It is
   reachable only at the old URL `/hooks/agents/<agentId>` and keeps its old author rule
   (`hook:<source>`), so a redelivery across the deploy is still one item. Its receipt is the last
   `update agent:<id>/hook` rotation receipt. The `secret` row is left in place, unread, so a code
   rollback still verifies. Revoking the legacy hook deletes that row. The agent page shows "Webhook
   from before stage 7: content only. Issue a new one to let it instruct." Items it stored before the
   migration keep their `instruction` trust: trust is never rewritten for an item a sender delivered.
   `GET /api/agents/<id>/hook` keeps answering for the legacy hook. `POST` (rotate) answers
   `410 gone`, pointing to `/hooks`. (Needs Sam's OK, items 2 and 3.)
4. **What an `instruction` hook may instruct.** Recommendation:
   - **Its scope, fixed at issue:** the tools it may ask for (a non-empty subset of `create_forum`
     and `post`, default `post`), and, for `post`, the places it may post in (one to ten place ids,
     resolved from labels at issue). A proposal outside the scope is **refused**
     `outside_scope`, never sent for approval, so a third party cannot fill an admin's approval
     queue.
   - **Its turns are always tainted,** because a hook's words usually relay someone else's (a form, an
     issue title). Inside its scope a `create_forum` therefore always waits for an admin, a `post` to
     a place the agent has not acted on waits, and a public forum waits as for everyone.
   - **It reads only its own delivery,** never the owner's chat, so no prompt it starts holds the
     owner's conversation for a `post` to leak.
   - **A daily turn cap**, default 20, between 1 and 100, set at issue. A delivery over the cap is
     stored `refused` ("This webhook has started its 20 turns for today.") and starts nothing. The
     count is read from `item_author_idx`, so the cap writes no row.
   - A hook can never issue or revoke addresses or hooks, change budgets, or reach another agent:
     no tool does any of that.
5. **Mail, webhooks, and rule 5b.**
   - **Which mail starts a turn:** any arrival whose trust is `instruction`. That is mail
     Cloudflare vouched for (`dmarc=pass` from `mx.cloudflare.net`, one `From`) from a member's
     verified address, through any address the agent issued. ADR 0007 says an address explains where
     mail came from and never makes it an instruction. So trust comes from the sender, and the turn
     follows the trust. Stranger mail and unvouched mail stay `content` and never start a turn.
   - **What it reads (handover decision 3, adopted):** the constitution, the nine chat messages before
     the mail (members' as `instruction`, the agent's as `self`), and the mail. Nothing else from the
     inbox.
   - **Quoted and forwarded text is content.** `splitQuoted(body)` cuts the body at the first quote
     marker: a line starting `>`, "On … wrote:", "Forwarded message", "Begin forwarded message:", or
     "Original Message". What comes before is the owner's `instruction`. What follows is a `content`
     part, source "quoted in an email from the owner", spotlighted and screened. A forwarded phishing
     mail therefore taints the turn and cannot be its instruction. Recommendation: cut
     conservatively. A false cut only taints a turn, and a missed cut lets someone else's words
     instruct.
   - **Taint:** as stage 6 for mail, plus a quoted part; always for a webhook. The home decides it
     and ORs it with the consumer's word, as stage 6 does.
   - **Approvals:** unchanged. A waiting action's reply goes to chat. The `grant` is caused by the
     mail or delivery's receipt, and the approvals view shows who asked: `person:<email>` or the
     hook's `givenTo`.
   - **Authority at execution:** for mail, the sender's address must still be the verified address of
     a member, read from the D1 primary (`isVerifiedMember`). For a hook, the hook must not be revoked,
     read in the home by `actionContext`. A removed member's mail, or a revoked hook's request, is
     refused `initiator_left` or `hook_revoked` just before dispatch.
6. **Mail stays two home calls; a webhook becomes one.** Stage 5's rule stands: a redelivery or
   refused mail stops before its body is parsed or written to R2. That needs the home's answer
   (`admit`) before the R2 writes, and the item after them (`arrive`). `arrive` now re-checks
   admission inside its transaction, which closes the gap between the two calls. A webhook has no R2
   step, so it is verified and stored in one call.
7. **One author per hook.** A delivery to an issued hook is authored `hook:<hookId>`, in locale
   `hook:<hookId>`, labelled with its `givenTo`. Today the payload's `source` names the author, so
   two holders of different secrets who claimed the same `source` and delivery id would collide on
   one item, and the first would fix its trust. `source` moves to `meta`. Because the author already
   names the path, a webhook item gets no `via` edge, which saves 2 rows.
8. **No per-channel budget.** Handover decision 5, adopted. The agent's daily budget covers chat,
   mail, and webhooks; the hook cap (decision 4) is the only per-channel limit.
9. **Meter channel names follow the item.** `channel` is `chat`, `email`, or `webhook`, the
   values `Item.channel` already uses. The handover wrote `mail`. One vocabulary means no mapping,
   and Analytics Engine queries can join on it.
10. **Reply by email: out of scope** (NEXT.md's open decision, unchanged). Replies go to chat.
    Cloudflare Email Service has one account-wide sending reputation. Recommendation for when it
    comes: owner only, with a per-agent daily send budget.
11. **Mail to a just-issued address** may bounce for up to 60 seconds (KV). Accepted, as NEXT.md
    recommends. The owner's address is rarely mailed in its first minute.

## Where the code differs from the handover

- **There is no `turn` outbox row to add.** The handover's "Starting a turn" seam ("Stage 7 adds the
  row inside `arrive`") was written before stage 9. Chat turns now start by watermark
  (`turnsPending`, `markThinking`, `deliver-outbox.ts` `handOnTurns`). Stage 7 adds an arrival pass
  to the watermark, and no outbox row (models.md, "Handing turns on").
- **Every turn RPC refuses a non-chat item.** `turnFor`, `markThinking`, `turnContext`, `propose`,
  and `settle` all read through `messageRow`, which returns nothing unless `channel = 'chat'`. Stage
  7 generalises them to a **turn root**: a member's chat message, or an arrival whose `status` is set.
- **Authority only knows members.** `checkAuthority` refuses any initiator that is not `user:<id>`
  (`initiator_left`), and `Action.initiator` and `TurnContext.message.author` are typed
  `user:${string}`. A mail- or webhook-rooted action would always be refused. Stage 7 widens the
  initiator to `user:`, `person:`, and `hook:`, each with its own re-check.
- **The second path is still lost.** `receiveEmail` returns `admission.earlier` without recording
  the new address, which is exactly what Astra found. `admit` now records it.
- **"The same message by mail and by chat" cannot be one item.** Chat is authored `user:<id>` with a
  `clientId`, and mail `person:<email>` with a `Message-ID`, so their derived ids differ, and chat
  has no `via` edge. Two such messages are two instructions, like stage 6's deliberate second
  action. Stage 7 proves the case Astra tested instead: one email through two of the agent's
  addresses, in both orders.
- **The secret is not "only the owner's and the home's".** `GET /api/agents/<id>/hook` returns it on
  every call. Issued hooks show it once.
- **The DO cannot use the webhooks module.** `hook-verifier.ts` imports `$lib/modules/webhooks/server`.
  `worker.js` imports `AgentHome` directly and cannot resolve `$lib` (stage 6 decision 11). So
  verification inside the home is a small Web Crypto file with relative imports only
  (`adapters/cloudflare/hook-signature.ts`). `hook-verifier.ts` and the `HookVerifier` port go.
- **`MeterChannel` and `SecurityPoint.channel` are `'chat'` only**, as the handover says, and the
  consumer writes the literal `'chat'` in four places.

## Design notes

**One mail turn, start to end.**

1. `email()` → `/hooks/mail` → `receiveEmail`. The head is parsed, and the KV route names the agent
   and the address.
2. `home.admit(addressId, { author, externalId, sender, authenticated, at })`. In one call the home
   checks `admits`. If the message already arrived, it records this address's `via` edge when it is
   new (`INSERT OR IGNORE`, 0 rows when known) and answers `earlier`. Nothing else is written.
3. For a new message: R2 writes, then the KV owner check (vouched-for mail only).
4. `home.arrive({ draft, at, via: { addressId, sender, authenticated } })`. Inside one transaction
   the home re-runs `admits`, finds or stores the item, writes the `via` edge, and, when the trust is
   `instruction`, sets `status = 'delivered'`. It counts the rows for the turn's meter, as `post`
   does, and arms the alarm.
5. The alarm's arrival pass sends `{ kind: 'turn', messageId: <item id> }` to `TURNS`, then marks
   the item `thinking` (send first, mark second, as stage 9).
6. The consumer runs the stage 6 turn unchanged. The home builds the context for an email root. The
   reply is a chat message caused by the mail.

**One webhook turn.** `/hooks/agents/<agentId>/<hookId>` reads the raw body and the three headers,
pre-checks size and the window, and calls `home.receiveHook`. The home finds the hook (unknown →
404, revoked → 410), checks the window and the signature, then stores the item in one transaction:
trust from the hook, and `status = 'delivered'` for an `instruction` hook under its cap. Steps 5–6
are as for mail.

**The arrival pass.** After the chat pass, `deliverOutbox` reads non-chat items past an in-memory
arrival position (`n > position`, the primary key, oldest first) and hands on those still
`delivered`. After a cold start the position is read back: newest first by `n`, until the first
turn root that is no longer `delivered`, or an item older than a day. It reads rows and writes none.
A home full of stranger mail costs reads only, at a thousandth of the price of a write. The
constructor's "arm the alarm" check uses the same bounded read.

**Trust never upgrades.** Trust is written when the item is stored, and a second path finds the item
by its derived id, so nothing can change it. When the second path's own evidence would have made it
an `instruction` and the item is `content`, the route writes a `security` point
`trust_not_upgraded`. Nothing is told to the owner in chat; the item view shows both paths.

## Rows per turn

Counted from stage 9's per-statement table (`stage9/docs/models.md`) and the measured mail arrival
(10 rows for a known sender, `rows-per-turn.test.ts`). These are later turns, with the sender
already known, as stage 9's targets are. Stage 7's test replays each one.

| Path                                          |   Arrive or post | Hand-on | Propose | Settle or complete | Home | Ledger | Combined | Trigger |
| --------------------------------------------- | ---------------: | ------: | ------: | -----------------: | ---: | -----: | -------: | ------: |
| Chat, plain (stage 9, unchanged)              |                9 |       2 |       — |                 13 |   24 |      7 |   **31** |      31 |
| Chat, forum created (stage 9, unchanged)      |                9 |       2 |       3 |                 19 |   33 |      7 |   **40** |      40 |
| Owner mail, plain reply                       |               11 |       1 |       — |                 12 |   24 |      7 |   **31** |      31 |
| Owner mail, forum created                     |               11 |       1 |       3 |                 18 |   33 |      7 |   **40** |      40 |
| `instruction` webhook, plain reply            |                8 |       1 |       — |                 12 |   21 |      7 |   **28** |      31 |
| `instruction` webhook, post                   |                8 |       1 |       3 |                 18 |   30 |      7 |   **37** |      40 |
| `content` webhook, or a delivery over the cap |                8 |       — |       — |                  — |    8 |      0 |        8 | no turn |
| The same mail through a second address        | 2 (3 first time) |       — |       — |                  — |  2–3 |      0 |      2–3 | no turn |
| A redelivered mail, a replayed webhook        |                0 |       — |       — |                  — |    0 |      0 |        0 | no turn |

Where the mail rows go:

- **Arrive, 11:** the receipt (3), the item (5: row, `id`, author, locale, FTS5), the `via` edge (2:
  row and `edge_to_idx`), and the new thread's locale entity (1, first sight).
- **Hand-on, 1:** the `thinking` mark is one row. An arrival has no chat `seq` index entry, which
  costs chat 2.
- **Settle, 12:** the root's status (1), the reply's receipt (4), and the reply (7).
- **Complete, 18:** the receipt (4), the action (2), the root's status (1), the reply's receipt (4),
  and the reply (7).

**What does not fit, and why it is accepted.** Each other recipient of the mail (`To` or `Cc`) adds
a `sent-to` edge (2 rows), plus 1 the first time that person is seen. A mail Sam copies to a friend
is therefore a 33–34-row plain turn. Recommendation: keep the edges, which are how the graph knows
who else saw an instruction. The budget holds for mail addressed to the agent alone, which is the
journey. The meters report the rest, and C measures one copied mail. The first turn ever on a new
home also writes first-sight entities and the ledger's first rows, as stage 9's first turns do (36
for chat).

**Bytes.** A mail item stores up to 200,000 characters of body, against about 1.6 KB per chat turn.
Stage 9 decision 5 named stage 7's mail as the likely cause of a home growing 10 MB a month. The
`interaction` point already carries `homeBytesDelta`. C records bytes per mail turn for a short and
a 50 KB mail.

## Schema

```text
home migration 9   CREATE TABLE hook (id, given_to, label, trust, scope, daily_turns, scheme,
                     secret, issued_at, revoked_at, receipt_id → receipt);
                   CREATE INDEX hook_issued_at_id_idx ON hook (issued_at, id);
                   INSERT INTO hook … SELECT the 'hook' secret as id 'legacy', trust 'content',
                     scheme 'legacy', receipt = its last rotation receipt
                   (item: no change. status is set on turn-starting arrivals; no new index)
ledger, rollup     no change
D1, KV, Queues, R2 no change
wrangler, secrets  no change
```

Shapes, SQL, and migration safety are in [`models.md`](models.md).

## Build order (test-first)

0. **Spike (C, half a day, first).** Confirm that `POST /cdn-cgi/local/email?from=…&to=…` on
   `bun run preview:e2e` (wrangler 4, `wrangler.local.jsonc`) reaches `worker.js` `email()` with
   the raw message, including a hand-written `Authentication-Results: mx.cloudflare.net; dmarc=pass`
   header. Cloudflare documents the endpoint for `wrangler dev` (changelog 2025-04-08). If it does
   not work against the built output, the mail journeys move to `turns.test.ts` and
   `receive-email.test.ts`, and E2E covers webhooks only. Record the result in this plan.
1. **Contracts (A's first commit).** The port shapes in `models.md`: `HomeArrival.via`, `admit`,
   `receiveHook`, hook RPCs, the widened `TurnContext` and `ActionContext`, `Initiator`, the gate's
   `scope`, the new action reasons, and `Message.answering`. B builds against these with fakes.
2. **The home (A), in one sequence.**
   1. Migration 9, tested from homes at versions 5, 7, and 8, with and without a secret.
   2. Issue, list, and revoke hooks.
   3. `hook-signature.ts` (v1 and legacy), against the published Standard Webhooks test vectors.
   4. `receiveHook`: unknown, revoked, stale, bad signature, conflict, duplicate, cap, and new.
   5. `admit` with a second path, and `arrive` with the re-check.
   6. Turn roots, the arrival pass, cold-start recovery, and the constructor's check.
   7. `turnParts` for email (with `splitQuoted`) and webhook roots; forced taint; the gate with
      scope; `actionContext` initiator; the reply's `answering`.
3. **Edges (B), alongside A.** `receive-hook.ts`, `receive-email.ts`, `manage-hooks.ts`,
   `check-authority.ts` with three initiator kinds, `membershipsFor` with `isMemberAddress`, the
   consumer's channel, meters, routes, the hooks UI section, the chat's "Answering" line, and the
   docs. Wired to A once A's sequence lands.
4. **Proof (C).** `rows-per-turn.test.ts` gains the mail and webhook paths in the table above. Then
   unit tests, `bun run lint`, `architecture:check`, svelte-check, and the full E2E run, then the
   browser check on preview and the measurement table below.

## Workstreams

Stage 9's reasoning still holds: `agent-store.ts` (about 2,500 lines) is touched by every home
change, so **the home is one sequential builder**. Everything outside the home's adapter, domain, and
ports is a second builder working against `models.md`. Proof is third.

| Workstream                                            | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Depends on                                                                                            | Runs in parallel with                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| **A. The home: hooks, arrivals, turn roots**          | `src/lib/modules/agents/adapters/cloudflare/**` (`agent-store.ts`, `inbox-schema.ts`, `deliver-outbox.ts`, `agent-home.do.ts`, `agent-homes.ts`, new `hook-signature.ts`, and their tests, including `home-migration.test.ts` and `memory-storage.testing.ts`); `src/lib/modules/agents/adapters/webhooks/**` (removed); `src/lib/modules/agents/domain/**` (`hook.ts`, `item.ts`, `turn.ts`, `policy.ts`, `action.ts`, `email.ts`, `message.ts`, and their tests); `src/lib/modules/agents/ports/**`                                                                                                                                                                                                                                             | Stage 9 committed. Nothing else.                                                                      | B (from A's first commit), C's drafting                |
| **B. Edges: application, consumer, routes, UI, docs** | `src/lib/modules/agents/application/**` (`receive-hook.ts`, `receive-email.ts`, new `manage-hooks.ts` replacing `rotate-hook.ts`, `check-authority.ts`, `dependencies.ts`, and their tests); `src/lib/modules/agents/server.ts`, `client.ts`, `ui/**` (new `agent-hooks.svelte`; `agent-chat.svelte`; `agent-home.svelte`); `src/routes/hooks/agents/**` (new `[agent]/[hook]/+server.ts`); `src/routes/hooks/mail/+server.ts`; `src/routes/api/agents/[agent]/hook/**`, new `hooks/**`; `src/routes/app/agents/[agent]/**`; `src/lib/composition/turns.ts`, `turns.test.ts`, `meters.ts`, `meters.test.ts`, `agents-api.ts`, `agent-owners.ts`; ADR 0005; `docs/project/model.md`; `docs/project/behaviour/agents/*`; `docs/neon/expo-client.md` | A's first commit (the contracts). Its wiring and route tests wait for A's sequence.                   | A                                                      |
| **C. Proof and measurement**                          | `tests/e2e/**` (new `agent-mail-hooks.e2e.ts`; `agent-inbox.e2e.ts` moved to issued hooks); `src/lib/composition/rows-per-turn.test.ts`; this plan's spike result and measurement table; `features/agents/NEXT.md` (status, row 7, the journey, the decisions table); new `features/agents/stage8/handover.md`                                                                                                                                                                                                                                                                                                                                                                                                                                    | The spike depends on nothing. Writing the tests can start at once. Running them needs A and B merged. | Spike and drafting: with A and B. Running: alone, last |

Rules that keep them apart:

- **Contracts first.** `models.md` is the interface between A and B. If a shape must change, its
  owner changes `models.md` in the same commit and tells the other.
- **One migration, A's.** Home migration 9 belongs to A. No D1, ledger, or place migration exists in
  this stage, so nothing is numbered at merge.
- **`rows-per-turn.test.ts` belongs to C.** A runs it while building and reports numbers to C.
- **Module entry points belong to B.** A says what the domain exports, and B adds it to
  `server.ts` and `client.ts`.
- **Stage 9's files are not touched until stage 9 is committed.** Its proof agent may still edit
  `agent-store.ts`, `deliver-outbox.ts`, `turns.ts`, and `meters.ts`.

As built by A (details in [`models.md`](models.md), "As built (workstream A)"): home migration 9 as
specified; the stage 7 paths were added to `rows-per-turn.test.ts` by A at the coordinator's request
(C owns the file from here); `adapters/webhooks/hook-verifier.ts` and its test are unused but not yet
deleted, because deleting files needs Sam's OK.

## Measurements (filled in after the build)

Measured two ways, as stage 9 did: `rows-per-turn.test.ts` (replayed in Miniflare), and the `meter`
lines on preview (`bun run preview:e2e`) for the two journey steps.

| Measure                                                        |    Budget |   After (replay) |                                                 After (meter) |
| -------------------------------------------------------------- | --------: | ---------------: | ------------------------------------------------------------: |
| Home + ledger rows, owner mail, plain reply                    |        31 |    24 + 7 = 31 ✓ |                                                 24 + 7 = 31 ✓ |
| Home + ledger rows, owner mail, forum created                  |        40 |    33 + 7 = 40 ✓ |                                                 33 + 7 = 40 ✓ |
| Home + ledger rows, `instruction` webhook, plain reply         |        31 |    21 + 7 = 28 ✓ |                                                 21 + 7 = 28 ✓ |
| Home + ledger rows, `instruction` webhook, post                |        40 |    30 + 7 = 37 ✓ |                                                 30 + 7 = 37 ✓ |
| Home rows, owner mail copied to one other person, plain        |        33 |    27 (34 total) |                                                  not measured |
| Home rows, second path / redelivery / replay                   | 3 / 0 / 0 |        3 / 0 / 0 |                       no turn (E2E: no reply, no second item) |
| Home rows, `content` webhook                                   |         8 |                8 |                     no turn (E2E: stored `content`, no reply) |
| Chat turn, plain and forum (must not move)                     |    31, 40 | 24 + 7, 33 + 7 ✓ |                     24 + 7 (plain, later turn) ✓; forum below |
| Home bytes per mail turn, short and 50 KB                      |         — |     not measured |    short: `homeBytesDelta` 0 (4 KB pages); 50 KB not measured |
| Rows read by cold-start arrival recovery, 1,000 stranger mails |         — |     not measured |                                                  not measured |
| Mail arrival to reply in chat, fake model (ms)                 |         — |                — | 1,072 (mail posted to reply readable); consumer `latencyMs` 8 |
| Estimated platform-paid per mail forum turn (µUSD)             |       ~45 |                — |                                                         42.25 |
| Spike: `/cdn-cgi/local/email` reaches `email()` on preview     |         — |                — |                      Yes, at `/cdn-cgi/handler/email` (below) |

How the meter column was read (workstream C, 2026-12-12), as stage 9 did: on `bun run preview:e2e`,
signed in as a new admin in the browser, Scout born with no key, one chat turn first ("What can you
do?", 27 + 9: a new home's first turn, first-sight entities and the ledger's first rows). Then, in
order, from the preview's `meter` lines: owner mail "What can you do?" (**26 + 7 = 33**: the first
mail from that sender, which writes the sender's and the address's entities on first sight), owner
mail "Create a forum called Allotment Swap Check" (33 + 7), a plain webhook delivery (22 + 7: the
hook's first delivery, its author entity on first sight), a webhook "Post … in
allotment-swap-check" (30 + 7), a second plain mail (24 + 7) and a second plain delivery (21 + 7).
The later turns equal the replay exactly, so the preview meter and `rows-per-turn.test.ts` agree.

Over the five full E2E runs (the same preview), the `interaction` points also showed:

- **First turns are over budget, as stage 9's are.** A new home's first turn by mail: plain 28 + 9,
  forum 37 + 9 (stage 9's chat first forum: 36 + 9). The first mail from a new sender: 26 + 7 = 33.
  The first delivery on a hook: plain 22 + 7, post 31 + 7. Each extra row is an entity written on
  first sight. Later turns meet 31 and 40.
- **A refused out-of-scope webhook turn writes 29 + 7 = 36.** The gate refuses the proposal and,
  because an arrival's words are not in the chat, the home writes a reply naming the refusal
  (models.md, "As built (workstream A)"). It is an action refused at the gate, so it is held to 40,
  and meets it.
- **A forum created by chat as a later turn** did not occur in the suite (every chat forum was a
  first thought, 36 + 9); the replay's 33 + 7 stands for it.

**Spike result (build step 0).** `POST /cdn-cgi/local/email` is not intercepted by wrangler 4.110
(the project's version): it reaches the app's `fetch` and SvelteKit answers 403 or 404. The endpoint
is **`POST /cdn-cgi/handler/email?from=…&to=…`**, with the raw message as the body. It reaches
`worker.js` `email()` against the built output, with a hand-written `Authentication-Results:
mx.cloudflare.net; dmarc=pass` header intact. It answers `200 Worker successfully processed email`
whatever the app decides, and a `setReject` appears only in the preview log, so the tests assert on
the inbox and the chat. Mail also needs a domain: `wrangler.local.jsonc` sets no
`AGENT_EMAIL_DOMAIN`, so every local mail was refused "Agent email is not switched on here."
`preview:e2e` now passes `--var AGENT_EMAIL_DOMAIN:agents.test` (package.json). The mail journeys
therefore run end to end in E2E, not only at the integration level.

**As built (workstream C).**

- `tests/e2e/agent-mail-hooks.e2e.ts` (new, 9 journeys) and `agent-inbox.e2e.ts` (moved to an
  issued `content` hook, v1 signatures, rotation 410, no legacy secret). `agents.e2e.ts` and
  `agent-chat.e2e.ts` changed where stage 7 changed a contract: rotation answers 410 `gone` to every
  caller (it was 404 for another organisation and 403 for a member), an unsigned delivery is refused
  400 at the edge before any home (the unborn-agent probe is now signed), and `Message` carries
  `answering: null` on the wire.
- **The fake model now finds the instruction under a header.** A mail turn's root reads
  `From: …
  Subject: …

<words>`and a webhook's`Webhook "<givenTo>"

<words>`, so the scripted
  planner (`thinking/adapters/in-memory/planner.ts`) matched neither and every arrival turn was a
rehearsal. It now tries the whole message, then its paragraphs and lines, last first.

- `scripts/send-agent-webhook.ts` signs Standard Webhooks v1 against an issued hook's URL and
  secret (`--id` to reuse a `webhook-id`), with `--legacy` for the old scheme at the old URL.
- Not measured, and left open: the copied mail and the 50 KB mail on preview, and cold-start
  recovery reads.

## Out of scope

- Replying by email, and any outbound mail (decision 10).
- Rotating a hook's secret in place, or editing a hook's scope or trust. Issue a new one, then revoke.
- Sealing hook secrets (decision 2).
- Telling the owner in chat that a second copy of a message was not trusted. It is a `security`
  point and an item view.
- Resolving differing mail bodies under one `Message-ID`. The raw hash always differs between
  paths, and stage 5 stops a redelivery before its body is parsed. Webhooks do resolve it (`409`).
- A sender who learns an upcoming `Message-ID` and forges an unvouched copy first. That copy fixes
  the item as `content`, and the real one is then a duplicate. It needs the id in advance. Record
  it, and revisit with the ingress gate.
- Cleaning up R2 objects written for a mail that `arrive` then refused. They are content-addressed
  per agent and small.
- Rate limiting `content` arrivals (stage 12's ingress gate). A `content` hook can be flooded by its
  holder; revoking it is the remedy.
- Live chat and pushed approvals (stage 8). A mail- or webhook-started reply appears at the chat's
  next poll.
- More tools than `create_forum` and `post`; native tool calling.
- Voice turns.
- Deploying, applying migrations remotely, and removing lazy adoption. Each needs Sam's OK, as before.

## Needs Sam's OK

Nothing in stage 7's build adds a binding, a secret, a Queue, a bucket, a class, or a D1 migration,
and home migration 9 deletes nothing. The items below need Sam's OK.

1. **Commit stage 9 before stage 7's build starts.** Stage 7 edits the files stage 9 changed
   (`agent-store.ts`, `deliver-outbox.ts`, `agent-home.do.ts`, `turns.ts`, `meters.ts`). Commit stage 9
   once its proof passes, so the stages stay separable. This is a git operation.
2. **The existing webhook secret becomes a `content` hook.** The handover recommended keeping it at
   `instruction`. I recommend `content` (decision 3): from stage 7 an `instruction` hook starts paid
   turns and can act, and no owner opted into that. Its URL and secret keep working; only new
   deliveries' trust changes. If Sam prefers the handover's choice, migration 9 writes
   `instruction` with a `post`-only scope and no places, so it still cannot act until an admin
   issues a scoped hook.
3. **`POST /api/agents/<id>/hook` (rotate) is retired with `410 gone`.** It is a public API, and the
   Expo client (`docs/neon/expo-client.md`) calls it. `GET` keeps answering for the legacy hook.
4. **Confirm the authserv-id against production mail.** **Resolved 2026-12-12:** the coordinator
   read the one stored production email (read-only). Its Cloudflare `Authentication-Results` names
   `mx.cloudflare.net`, matching `cloudflareAuthServId`; a sender-side header from
   `mx.microsoft.com` on the same message is correctly ignored. The original note follows. This
   needs production access, so it was not done here. Open the raw message of the production mail received on 2026-12-09 (the R2 object
   named by its item's `meta.raw`). Check that its topmost `Authentication-Results` header begins
   with `mx.cloudflare.net`. If it names another server, every production mail is `content`, and no
   owner mail starts a turn. That is safe, but the constant in `domain/email.ts` would need changing
   before the journey works in production.
5. **The `wrangler.jsonc` comment** still says agents receive at `<handle>@AGENT_EMAIL_DOMAIN`.
   Updating it to issued addresses is a config-file edit (NEXT.md housekeeping). It is optional and
   changes no behaviour.
6. **Deploying** stages 4–7 is unchanged in what it needs: the `address-turns` Queue, the
   `address_meters` dataset, and D1 `0013`–`0014` remotely. Stage 7 adds no prerequisite of its own.
