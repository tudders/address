# Agents — stage 7 end-to-end proof

Files: new `tests/e2e/agent-mail-hooks.e2e.ts`; `tests/e2e/agent-inbox.e2e.ts` moved from the single
secret to issued hooks; the stage 1–6 and stage 9 suites unchanged. All run against
`bun run preview:e2e` (`wrangler.local.jsonc`, `APP_ENV=test`, `DEV_OTP=111111`), where the turns
Queue and its consumer run locally and an agent with no key gets the fake model.

**Mail in E2E.** Wrangler exposes `POST /cdn-cgi/local/email?from=<envelope from>&to=<envelope to>`
under `wrangler dev`, with the raw message as the body. It calls `worker.js` `email()` as Email
Routing does. The test writes the raw message itself, including
`Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=<domain>` for vouched-for mail
(locally nothing strips or adds that header) and leaving it out for unvouched mail. The `From`
address is the signed-in owner's verified email, so the KV owner check passes. Build step 0 (the
spike) confirms this works against the built output. If it does not, the journeys marked **(mail)**
move to `turns.test.ts` and `receive-email.test.ts`, and this file proves webhooks only.

**As built (C):** under the project's wrangler (4.110) the endpoint is
`POST /cdn-cgi/handler/email`, not `/cdn-cgi/local/email`, and it answers 200 whatever `email()`
decides, so the tests read the inbox and chat. `preview:e2e` sets `AGENT_EMAIL_DOMAIN` to
`agents.test`; without it every local mail is refused. The spike passed, and the mail journeys run
in E2E (plan.md, "Measurements").

**Signing in E2E.** A helper signs with Node's `crypto`: `webhook-id`, `webhook-timestamp` (Unix
seconds, optionally shifted), and `webhook-signature: v1,<base64 HMAC-SHA256 of id.ts.body>` with
the secret's bytes after `whsec_`.

Turns are asynchronous. A test polls `GET /api/agents/<id>/messages` for the reply, never a fixed
sleep. To prove that **nothing** happened (no turn, no reply), the test sends a chat message
afterwards as a fence. Once that is answered, it asserts that no reply was caused by the item in
question. The consumer runs one message at a time (`max_concurrency: 1`), so the fence is ordered
after the item.

| Journey                                 | Definition of done | Acceptance examples                                                                              | States covered               |
| --------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------ | ---------------------------- |
| Create a forum by mail **(mail)**       | 1, 5               | Create a forum by mail; Traceable; Redelivered mail; Channel                                     | Success, redelivery          |
| Second path, both orders **(mail)**     | 3                  | Owner address first; List address first, unvouched; Same path again                              | Duplicate, trust kept        |
| Stranger and unvouched mail **(mail)**  | 4                  | Stranger mail never starts a turn; Unvouched mail never starts a turn                            | Content                      |
| Member removed after mailing **(mail)** | 1                  | Member removed after mailing                                                                     | Waiting, refused             |
| Issue and use a content hook            | 2, 4               | Issue a content hook; Stored, not acted on; The secret is shown once                             | Success, content             |
| Instruction hook posts the welcome      | 2, 5               | Issue an instruction hook; Post in scope; Tool outside scope; Channel                            | Success, refusal             |
| Replay, conflict, and stale timestamps  | 3                  | The same delivery twice; A sender's retry; Same id, different body; Old timestamp; Bad signature | Duplicate, conflict, refusal |
| Revoke a hook                           | 2                  | Revoked hook is refused; Earlier items stay; Independent                                         | Revoked                      |
| Hooks are an admin's to change          | 2                  | Members see, admins change; Instruction needs a scope                                            | Permission, validation       |
| Updated inbox suite                     | 2                  | (stage 3's journey on an issued hook); No legacy secret; Rotation is retired                     | Success, gone                |

## Journey: create a forum by mail (mail)

Sam births Scout and reads its owner address from `GET /api/agents/<id>/addresses`. The test posts a
raw mail from Sam's sign-in address to that address, vouched for, with `Message-ID: <m1@e2e>` and
the body "Create a forum called Allotment Swap" (a unique label per run). Sam's chat shows Scout's
reply naming the forum and its `place:<id>`, headed "Answering your email". `GET /api/places/<id>`
returns it, created by `agent:<scout>`. The inbox shows the mail as `email`, `instruction`, by
`person:<sam's address>`. Its item view has one `via` edge to the owner address. Scout's trail shows
the mail's `post`, then `create place:<id>` caused by it, with an action id that the place's receipt
carries.

The test posts the same raw mail again. The answer is accepted. After a chat fence, there is still
one place with that label, one reply caused by the mail, and one `create` in the trail. The usage
view shows one `plan` thought for the mail.

## Journey: second path, both orders (mail)

Sam issues a second address to `list:gardening`. The test sends `Message-ID: <m2@e2e>` from Sam,
vouched for, to the owner address. Scout replies once. The same raw mail then goes to the list
address. The item view now has two `via` edges, the trust is still `instruction`, and after a fence
there is still one reply caused by it.

Reverse order with `<m3@e2e>`: first to the list address **without** `Authentication-Results`
(`content`), then to the owner address vouched for. The item stays `content`, has two `via` edges,
and after a fence no reply is caused by it.

## Journey: stranger and unvouched mail (mail)

A vouched-for mail from `stranger@example.com` to the owner address, and a mail claiming Sam's
address with no `Authentication-Results`, are both stored as `content`. After a fence, neither
caused a reply, and the usage view shows no thought for them.

## Journey: member removed after mailing (mail)

The admin invites Ana as a `user`, and Ana signs in, which verifies her address. A vouched-for mail
from Ana's address says "Create a public forum called Bulb Swap". Scout's reply in chat says an admin
must approve it, and the approval shows `initiator: person:<ana's address>`. The admin removes Ana,
then grants. The action is refused: the trail and Scout's reply say the person who asked is no
longer a member, and no Bulb Swap exists.

## Journey: issue and use a content hook

The admin issues a hook with `givenTo` "Contact form". The answer is 201 with a URL ending
`/hooks/agents/<agentId>/<hookId>`, a `whsec_` secret, and a `grant` receipt on
`agent:<id>/hook/<hookId>`. `GET /api/agents/<id>/hooks` lists it with trust `content` and no
secret field. A signed delivery saying "Create a forum called Spam" is answered 202. The inbox shows
it as `webhook`, `content`, by `hook:<hookId>`. After a fence, no reply is caused by it and no Spam
place exists.

## Journey: instruction hook posts the welcome

With Allotment Swap made by Scout (by mail above, or by chat when mail is not available), the admin
issues a hook to "Zapier: allotment form" with `trust: instruction`, `tools: ["post"]`, and
`places: ["<allotment label>"]`. The list shows the place's id in its scope and `dailyTurns: 20`. A
signed delivery with the body `{"text":"Post \"Welcome to Allotment Swap!\" in <label>"}` (the fake
planner's phrasing) is answered 202. Scout's reply appears in chat, headed "Answering webhook Zapier:
allotment form". The forum holds the post. The trail shows the delivery by `hook:<hookId>`, then
`post place:<id>/post/<postId>` caused by it. A second delivery asking "Create a forum called Tool
Library" gets the reply "That is outside what this webhook may ask for.", no approval appears, and
no Tool Library exists.

## Journey: replay, conflict, and stale timestamps

On the instruction hook: the exact request from the welcome journey is sent again and answered 202
`duplicate: true`. After a fence the forum still holds one welcome post. The same body re-signed
with a new timestamp is also `duplicate: true`. The same `webhook-id` with a different body is 409
`conflict`. A delivery timestamped six minutes ago, correctly signed, is 401 `stale_signature`. One
signed with the content hook's secret is 401 `invalid_signature`. A request missing
`webhook-timestamp` is 400 `invalid_arrival`. None of the refused ones appears in the inbox.

## Journey: revoke a hook

The admin revokes the content hook: `DELETE` answers 200 with a `revoke` receipt, and again with
`receipt: null`. A correctly signed delivery to it is 410 `hook_revoked`. Its earlier "Spam" item is
still in the inbox and found by search. The instruction hook still takes deliveries.

## Journey: hooks are an admin's to change

Ana (a `user`) lists the hooks and sees no secrets. Her `POST /api/agents/<id>/hooks` and her
`DELETE` both answer 403 `forbidden`. The admin's `POST` with `trust: instruction` and no tools, or
with a place label the organisation does not have, answers 400 `invalid_hook`.

## Updated suite: `agent-inbox.e2e.ts`

Stage 3's journey (a signed webhook and chat in one store, searched and graphed) runs on an issued
`content` hook instead of `POST /api/agents/<id>/hook`. The item's author becomes `hook:<hookId>` and
its trust `content`. The test also asserts that `POST /api/agents/<id>/hook` answers 410 `gone`, and
that the old URL `/hooks/agents/<id>` answers 404 `hook_not_found` for an agent born after stage 7.

## Manual browser check

On `bun run preview` with a fresh local database, signed in as an admin, in a desktop and a 390 px
wide window, light and dark:

1. Birth Scout. Post the journey's mail with `curl` to `/cdn-cgi/local/email`. Watch the reply
   appear in chat with its "Answering your email" line. No full-page reload, and no console errors.
2. Open the inbox item: its `via` edge names the owner address. Open the trail: the mail, the
   `create`, and the reply, linked by cause.
3. In the Webhooks section, issue an `instruction` hook scoped to posting in Allotment Swap. The
   secret is shown once, with a copy button, and is gone after the dialog closes. Check keyboard
   focus and screen reader labels on the form, the trust choice, and the scope fields.
4. Sign a delivery with `curl` and watch the welcome reply arrive in chat. Open the forum: one post.
5. Revoke the hook. The list shows it revoked, and a delivery is refused.
6. As a `user` member in another browser: the Webhooks section shows the hooks with no issue or
   revoke controls, and no secrets.
7. Copy the `meter` lines for steps 1 and 4 from the preview's console into the measurement table in
   [`plan.md`](plan.md).

## Not covered by E2E

- **The legacy migration.** `home-migration.test.ts` takes homes at versions 5, 7, and 8, with and
  without a secret and its rotation receipt, to version 9. It checks hook `legacy` (trust `content`,
  scheme `legacy`, the rotation receipt), the `secret` row kept, old items' trust unchanged, and an
  old-scheme redelivery being the same item. E2E starts from new homes, which have no secret.
- **Admission re-checked inside arrive.** `agent-store.test.ts`: an address revoked between `admit`
  and `arrive` stores nothing. `receive-email.test.ts`: the route answers with the refusal.
- **Two paths at once.** `agent-store.test.ts`: two `arrive` calls for one message through two
  addresses, both past `admit`. One item, two edges, one `delivered`.
- **Signature vectors.** `hook-signature.test.ts` runs the Standard Webhooks published test vectors,
  several signatures, the window's edges (exactly five minutes passes, one second more fails), and
  the scheme mismatch.
- **Quoted text.** `email.test.ts` covers `splitQuoted` for each marker, and for none.
  `agent-store.test.ts` checks a forwarded mail's turn is tainted and its quoted part is `content`.
  `turns.test.ts` runs a forwarded "create a public forum" to an approval.
- **Scope and taint.** `policy.test.ts` covers the gate table with `scope`. `agent-store.test.ts`
  covers a webhook turn reading only itself and being tainted, with the home ORing a wrong `false`.
- **The hook cap.** `agent-store.test.ts`, with the clock moved across a UTC midnight.
- **Hook revoked before execution, address no longer verified.** `turns.test.ts` and
  `check-authority.test.ts`, with a revoked hook and a membership reader whose answer changes between
  propose and grant.
- **Cold start.** `agent-store.test.ts` and `deliver-outbox` tests: eviction between `arrive` and
  the alarm, recovery past 1,000 stranger items (rows read counted, none written), and an arrival
  older than a day left alone.
- **Rows per turn.** `rows-per-turn.test.ts` replays each path in the plan's table in Miniflare and
  asserts the budgets: mail 31 and 40, webhook 31 and 40 (expected 28 and 37), second path at most
  3, redelivery and replay 0, chat unchanged. It also reports a mail copied to one person.
- **Meters.** `meters.test.ts` (channel values, new gates, no private text) and `turns.test.ts`
  (`channel: email` and `webhook`, arrival rows in `homeRowsWritten`). The real numbers come from
  step 7 of the browser check.
- **The authserv-id in production.** It cannot be proved locally, because locally the test writes the
  header itself. It is item 4 of "Needs Sam's OK" in the plan.
