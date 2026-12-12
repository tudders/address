# Agents — stage 5 end-to-end proof

Files: `tests/e2e/agents.e2e.ts`, `tests/e2e/thinking.e2e.ts`, `tests/e2e/places.e2e.ts`, and the
stage 2–4 suites, run against `bun run preview:e2e` with `DEV_OTP=111111`.

| Journey                     | Definition of done | Acceptance examples | States covered   |
| --------------------------- | ------------------ | ------------------- | ---------------- |
| Stage 1–4 suites, unchanged | 2, 5               | Chat unchanged      | Success, refusal |
| Member, not admin           | 4                  | Member, not admin   | Permission       |
| No key, rehearsal           | 1                  | No key              | Empty            |
| Unborn place                | 5                  | Unborn place        | Not found        |

## Journey: member, not admin

The admin invites Ana as a `user`, and she accepts. Ana opens Scout: she can send a chat message and
read the inbox. `POST /api/agents` (birth), `PATCH`, hook rotation, `GET hook`, and issuing or revoking
an address each answer 403 `forbidden`. Her page shows no amend, rotate, or issue controls. The admin
can still do each of them.

## Journey: no key, rehearsal

A fresh owner opens Scout's thinking page: the key shows "No key chosen". A thought rehearses as
stage 3 did. `GET /api/thinking/agents/<id>` reports `key: null`.

## Journey: unborn place

`GET` on a well-formed place nobody opened is 404. The test then confirms through the places API
that nothing appeared.

## Not covered by E2E

- Choosing, rotating, and revoking a real key needs a working OpenRouter key. These are proved
  instead with the in-memory provider, through the composition (`thinking-keys.test.ts`), and on
  Node SQLite for the ledger.
- The stale reservation is proved in `ledger-store.test.ts` and `think` tests (save between read and
  reserve; zero gateway calls).
- Mail authentication, ambiguous `From`, sender policy, and redelivery before R2 are proved in
  `email.test.ts` and `arrivals.test.ts` (with an R2 fake counting puts).
- Member keys are proved in the auth KV adapter tests.
- Range paging is proved by the existing places directory tests and a local `rows_read` comparison
  recorded in the plan.
