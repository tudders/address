# Agents — stage 6 end-to-end proof

Files: new `tests/e2e/agent-actions.e2e.ts`; updated `tests/e2e/agent-chat.e2e.ts`,
`tests/e2e/agents.e2e.ts`, `tests/e2e/places.e2e.ts`, and `tests/e2e/thinking.e2e.ts`; the stage 1–5
suites. All run against `bun run preview:e2e` (`wrangler.local.jsonc`, `APP_ENV=test`,
`DEV_OTP=111111`), where the turns Queue and its consumer run locally and an agent with no key gets
the fake model.

Turns are asynchronous: each test sends a message, then polls `GET /api/agents/<id>/messages` (or
waits for the chat to show the reply), never a fixed sleep.

| Journey                            | Definition of done | Acceptance examples                                                               | States covered                        |
| ---------------------------------- | ------------------ | --------------------------------------------------------------------------------- | ------------------------------------- |
| Stage 1–5 suites, updated          | 2, 6               | Chat retry; every earlier example                                                 | Success, refusal                      |
| Create a forum from chat           | 1, 3               | Create a forum; Traceable; Plain reply                                            | Success                               |
| Deliberate second action           | 2                  | Deliberate second action; Chat retry                                              | Success, retry                        |
| Approval: public forum             | 4                  | Public forum; Shown in activity; Grant; Revoke; Member, not admin; Resolved twice | Waiting, granted, revoked, permission |
| Initiator removed before the grant | 4                  | Initiator removed                                                                 | Refusal                               |
| Second agent reuses the forum      | 1, 2               | Reuse                                                                             | Success                               |
| Outsider sees nothing              | 5                  | Outsider                                                                          | Not found                             |
| Labels per organisation, old links | 5                  | Labels are per organisation; Old slug link; Permanent id; No label                | Success, not found                    |
| Zero budget through the Queue      | 1                  | Zero budget mid-thought                                                           | Refusal                               |
| Retried birth                      | 2                  | Retried birth; Changed birth; Retry at the cap                                    | Success, conflict                     |

## Updated suites

- `agent-chat.e2e.ts`: the reply is no longer the placeholder's "received". A message asking for no
  action gets the fake model's rehearsal reply, and the message moves `delivered → thinking →
answered`. The send, retry, and catch-up assertions are otherwise unchanged.
- `places.e2e.ts` (workstream A): "a slug is global" becomes "a label is per organisation", and the
  existing journey uses id URLs after creation.
- `thinking.e2e.ts`: an owner chat turn shows as a `plan` thought in the agent's usage view.

## Journey: create a forum from chat

Sam births Scout and sends "Create a forum called Allotment Swap". The chat shows the message
thinking, then Scout's reply naming the forum and its `place:<id>`. `GET /api/places/<id>` returns
it: title Allotment Swap, label `allotment-swap`, visibility `organisation`, created by
`agent:<scout>`. In Scout's trail, Sam finds `create place:<id>` with an action id, caused by his
message's receipt, and its link opens the forum. The forum's receipts (`/api/places/<id>/receipts`)
show one `create` by `agent:<scout>` carrying the same action id. Sam then sends "What can you do?":
Scout replies, and the trail gains no action.

## Journey: deliberate second action

After the forum exists, Sam sends `Post "Welcome!" in Allotment Swap` with one `clientId`, then
resends the same request with the same `clientId` (a client retry): one message, one turn. He then
sends the same text with a new `clientId`. The forum holds two posts with the text "Welcome!", and
Scout's trail holds two `post` receipts with different action ids.

## Journey: approval for a public forum

The admin invites Ana as a `user`. Ana sends Scout "Create a public forum called Seed Library".
Scout replies that an admin must approve it. Both Ana and the admin see it under "Waiting for
approval" on Scout's page, with what it would do, who asked, and why ("public"). Ana sees no Grant or
Revoke buttons, and her `POST /api/agents/<id>/approvals/<approvalId>` with `grant` is 403
`forbidden`. The admin presses Grant: the approval shows granted, Scout posts a follow-up reply, and
Seed Library appears in the public directory (`GET /api/places`). The trail shows the `grant`
receipt, then `create place:<id>` caused by it. Granting again returns the same; revoking now is 409
`conflict`.

Ana asks for a second public forum, "Tool Library". The admin presses Revoke. The trail shows the
`revoke` receipt, the action is refused with "An admin declined this.", and no Tool Library exists.

## Journey: initiator removed before the grant

Ana asks for a public forum "Bulb Swap", and it waits. The admin removes Ana from the organisation,
then grants. The action is refused: Scout's reply and trail say the person who asked is no longer a
member, the completion receipt's result is `refused`, and no Bulb Swap exists.

## Journey: second agent reuses the forum

With Allotment Swap made by Scout, Sam births Ranger and sends it "Create a forum called Allotment
Swap". Ranger replies that the forum already exists and it will use it. The organisation still has
one place with that label. Ranger's trail shows `find place:<id>` with an action id; the forum's
receipts are unchanged.

## Journey: outsider sees nothing

A second owner, in organisation P, and a signed-out page each request Allotment Swap by id URL, by
label URL, through `/api/places/<id>`, and through `/api/places/<id>/receipts`. Every one is 404,
with the same body as a place that never existed. `GET /api/places` does not list it.

## Journey: labels per organisation, old links

Sam creates a place labelled `general` in the console; the second owner creates `general` in P.
Both succeed, and each opens their own. A place created with a label redirects from
`/app/places/<label>` to `/app/places/<id>`, and `/api/places/<label>` answers for a member. A place
created with no label opens at its id URL.

The migration case (a place created before `0013`, opened by its old slug link) is proved by the
D1 adapter tests against a database migrated from `0012`, not here: E2E starts from an empty
database.

## Journey: zero budget through the Queue

Sam sets Scout's daily budget to $0 on the thinking page and sends "Create a forum called Pea
Swap". The message settles `refused` with the budget's reason, the usage view shows no new call,
and no place exists. (The race where the budget is saved between enqueue and reservation is proved
in `turns.test.ts`.)

## Journey: retried birth

The admin posts `POST /api/agents` with a `clientId` twice, with the same body: both answer 201 with
the same agent id and owner address, and the list holds one new agent. The same `clientId` with a
different name is 409 `conflict`. At five agents, retrying the fifth birth's request still returns
that agent.

## Manual browser check

On `bun run preview` with a fresh local database, signed in as an admin, in a desktop and a 390 px
wide window, light and dark:

1. Birth Scout. Send "Create a forum called Allotment Swap" in chat. Watch the message move to
   thinking, then answered. No full-page reload, and no console errors.
2. Open the trail: the `create` row shows the action id and links to the forum. Open the forum: it
   shows Scout as creator, and its receipts show the same action id.
3. Send `Post "Welcome!" in Allotment Swap` twice. The forum shows two posts.
4. Send "Create a public forum called Seed Library". "Waiting for approval" appears in the trail
   section with Grant and Revoke. Grant it; the forum appears, and the follow-up reply arrives in
   chat. Check keyboard focus and screen reader labels on both buttons.
5. As a `user` member in another browser: the approval shows with no buttons, and chat works.
6. Sign in to a second organisation: the Allotment Swap id URL and label URL are not found.
7. Copy the `meter` log lines for step 1 from the preview's console into the measurement table in
   [`plan.md`](plan.md).

## Not covered by E2E

- **The lost acknowledgement.** Proved in `turns.test.ts`, with a place adapter that commits and then
  throws, and a second delivery: one place, one post, one place receipt, one completed action, and
  one model call. Also in `place-store.test.ts` on Node SQLite, for `open`, `startThread`, and
  `reply`.
- **Same id, changed input.** `place-store.test.ts` (`conflict`, nothing written) and
  `turns.test.ts` (action `failed`).
- **Rule 5b and `self`.** E2E cannot deliver stranger mail. `policy.test.ts` covers the gate table.
  `agent-store.test.ts` covers taint from inbox items and tainted `self` replies, the home OR-ing a
  wrong `false`, `content_root`, and migration 7 on an old home. `prompt.test.ts` covers `self` as
  `assistant`, unwrapped and unscreened. `turns.test.ts` runs a tainted turn end to end with the fake
  model.
- **The real model.** Haiku 5.5 is proved through the OpenRouter gateway with a recorded response
  (`model-gateway.test.ts`), and a real call is made by hand on preview only if Sam provides a key.
- **Approver demoted.** `turns.test.ts`, with a membership reader that changes the role between grant
  and execution.
- **Birth reconciliation.** `birth-agent.test.ts`, with a home that commits and then throws.
- **Last attempt and redelivery.** `turns.test.ts` (final attempt settles `failed`; a settled message
  is acknowledged with no work).
- **Meters.** `meters.test.ts` and `turns.test.ts`, with a recording `METRICS` fake: point shapes, no
  private text, and rows summed over the turn. The real numbers come from step 7 of the browser
  check.
- **Config.** `check-wrangler-configs.ts` runs in `architecture:check`, and fails if the local config
  drops the Queue consumer or differs in its settings.
