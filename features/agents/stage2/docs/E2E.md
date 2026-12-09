# Agents — stage 2 end-to-end proof

File: `tests/e2e/agent-chat.e2e.ts` (runs against `bun run preview:e2e`, `DEV_OTP=111111`).

| Journey                                | Definition of done | Acceptance examples                             | States covered                      |
| -------------------------------------- | ------------------ | ----------------------------------------------- | ----------------------------------- |
| Send, retry, and catch up over the API | 1, 2, 3, 4         | Send, Reply, Catch-up, Retry, Trail             | Success, idempotency, async arrival |
| Refusals in the documented shape       | 1, 2               | Conflict, Empty / too long, Smuggled, Isolation | Error, permission                   |
| Chat in the console                    | 1, 3               | Console                                         | Empty, success, no reload           |

## Journey 1: the API round trip

1. Sign in fresh and birth an agent through `POST /api/agents`.
2. `POST /messages` with a padded body and a UUID `clientId`. Expect 202, the trimmed body,
   `delivered`, and a `post` receipt for `agent:<handle>/message/<id>`.
3. Send it again with the same `clientId`. Expect the same receipt id.
4. Poll `GET /messages?after=<message.cursor>` until it returns the owner's message `answered`, then
   the reply `received` with `causeId` the message id.
5. After the reply's cursor, expect `{ items: [], next: null }`. `limit=1` from the start gives a
   `next`.
6. In the trail, the newest receipt is the agent's `post`, caused by the owner's, at depth 1.

## Journey 2: refusals

Expect 400 `invalid_request` for `organizationId`, `actor`, `userId`, an unknown field, a missing
`clientId`, and `?cursor=` on the feed. Expect 400 `invalid_message` for a blank body, 4,001
characters, and a malformed clientId. Expect 409 `client_id_conflict`, 415 for a non-JSON body, and
404 for a missing agent. Then check that nothing refused was stored, and that another
organisation's member gets 404 for both GET and POST.

## Journey 3: the console

1. Open `/app/agents/<handle>` and see the empty chat.
2. Mark the window, type "Hello, Scout", and press **Send**.
3. See two messages: the owner's, `answered`, and the agent's "received". The composer is cleared and
   the window mark survives, so there was no reload.
4. Visit again and see both messages, read from the home.

## Not covered by E2E

Redelivery of a turn, settling twice, `thinking`, refusals, failures, and a turn that can't be handed
on. These are proved in `adapters/cloudflare/agent-store.test.ts`, because the placeholder never
refuses or fails and a real alarm can't be made to fail on demand from the browser.
