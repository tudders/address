# Agents — stage 3 end-to-end proof

File: `tests/e2e/agent-inbox.e2e.ts` (runs against `bun run preview:e2e`, `DEV_OTP=111111`).

| Journey                                          | Definition of done | Acceptance examples                                         | States covered                |
| ------------------------------------------------ | ------------------ | ----------------------------------------------------------- | ----------------------------- |
| Webhook and chat in one store, searched, graphed | 1, 2, 3, 4, 5      | One store, Search, From X, Caused, Signed webhook, Rotation | Success, idempotency, refusal |
| Refusals in the documented shape                 | 2, 3               | Isolation, Signed webhook (refusals)                        | Error, permission             |
| The inbox in the console                         | 1, 2, 4            | Signed webhook, Search, From X                              | Empty, success, no reload     |

## Journey 1: the API

1. Sign in fresh, birth an agent. A webhook before any secret is 400 `hook_not_configured`.
2. `POST /api/agents/<h>/hook {}` makes a secret; `GET` returns the same one; the receipt is an
   `update` on `agent:<h>/hook`.
3. A signed delivery is 202 `{ id, receiptId, duplicate: false }`. Sending it again returns the
   same id with `duplicate: true`. A wrong signature is 400 `invalid_signature`.
4. A chat message is sent and answered as in stage 2.
5. The inbox lists reply, message, webhook, newest first, with trust `content`, `instruction`,
   `instruction`. `q=welcom` finds the webhook with marked hits; `author=hook:zapier` filters;
   `limit=1` gives a `next`.
6. The webhook's item view has `from hook:zapier` and `mentions place:allotment-swap`; the chat
   message's lists the reply and a depth-1 receipt under `caused`. The trail has the `post` by
   `hook:zapier`.

## Journey 2: refusals

`?cursor=` 400 `invalid_request`; `author=bob` and `q=***` 400 `invalid_query`; an unknown item and
an unknown agent 404; `/hooks/mail` from outside 404; another organisation 404 for the inbox and the
hook secret (read and rotate).

## Journey 3: the console

Open the agent; the inbox is empty and the Addresses section shows the webhook URL. **Make a secret**
shows it; a signed delivery then appears on **Refresh** with a `webhook` badge; searching "welcome"
marks the hit; opening it shows the body and the `mentions` edge; clicking the author filters the
inbox to `hook:zapier`. The window mark survives: no reload.

## Not covered by E2E

Email: Playwright can't drive the Worker's `email` handler, so it is proved by unit tests on
constructed raw messages (`domain/email.test.ts`, `application/arrivals.test.ts`) and by a manual run
through wrangler's local trigger (`POST /cdn-cgi/handler/email?from=&to=`) with
`AGENT_EMAIL_DOMAIN=agents.test`: owner's authenticated mail → `instruction`, a stranger's reply →
`content` in the same thread, unknown recipient → rejected. Voice has no provider and is proved by
`arrivals.test.ts`. The move of a stage 2 home and the interpret seam are proved in
`adapters/cloudflare/inbox-store.test.ts`.
