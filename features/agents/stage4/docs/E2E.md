# Agents — stage 4 end-to-end proof

Files: `tests/e2e/agents.e2e.ts`, `tests/e2e/agent-chat.e2e.ts`, `tests/e2e/agent-inbox.e2e.ts`
(against `bun run preview:e2e`, `DEV_OTP=111111`).

| Journey                               | Definition of done | Acceptance examples      | States covered        |
| ------------------------------------- | ------------------ | ------------------------ | --------------------- |
| Stage 1–3 suites, unchanged           | 1, 2               | Chat unchanged, Mismatch | Success, refusal      |
| Another organisation and an unborn id | 1, 3               | Mismatch, Unborn         | Permission, not found |
| The sixth agent                       | 4                  | Cap                      | Refusal               |

## Journey: another organisation and an unborn id

Owner A births Scout. Owner B (another organisation) gets 404 `not_found` for Scout's profile,
messages, inbox, trail, addresses, and hook, and for `POST` messages, `PATCH`, hook rotation, and
issuing an address. A well-formed id nobody birthed gets the same 404 for owner A, and a signed-looking
webhook to it is 404.

## Journey: the sixth agent

A fresh owner births five agents through the API (201 each); the sixth is 403 `agent_limit`, and
the list still shows five.

## Not covered by E2E

Adoption needs a home born before stage 4, which a fresh run cannot make: proved on Node SQLite
(`agent-store.test.ts`, a home migrated through 5 then adopted) and in the adapter test. The
member-address key and the email trust rule are proved in `arrivals.test.ts` and the auth projection
test; mail through wrangler's local email trigger as in stage 3. "Stores nothing" is proved on Node
SQLite by listing `sqlite_master` after unborn reads.
