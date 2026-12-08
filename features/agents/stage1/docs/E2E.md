# Agents — stage 1 end-to-end proof

File: `tests/e2e/agents.e2e.ts` (runs against `bun run preview:e2e`, `DEV_OTP=111111`).

| Journey                                    | Definition of done | Acceptance examples | States covered             |
| ------------------------------------------ | ------------------ | ------------------- | -------------------------- |
| Birth an agent and open its home           | 1, 2, 3            | Empty, Birth, Home  | Empty, success, navigation |
| Refuse a taken handle across organisations | 4                  | Taken, Isolation    | Error, permission          |
| Refuse a malformed handle                  | 4                  | Malformed           | Error                      |

## Journey 1 — birth and home

1. Sign in as a fresh owner; follow **Agents** in the navigation.
2. See the empty state.
3. Fill handle (unique per run), name, purpose; submit **Birth agent**.
4. See the agent listed with `agent:<handle>`; the document is not reloaded.
5. Open it; see the purpose and exactly one receipt with verb `create`, target `agent:<handle>`,
   and witness `platform`.

## Journey 2 — taken handle and isolation

1. Owner A births `<handle>`.
2. Owner B (fresh organisation) tries to birth the same handle and is told it is taken; their list
   stays empty.
3. Owner B opens `/app/agents/<handle>` and gets "not found".

## Journey 3 — malformed handle

1. Submit handle `Bad Handle!`; see the handle rule; the list is unchanged.

## Not covered by E2E

Home-failure compensation is proved in `application/birth-agent.test.ts` with a failing fake home;
a real Durable Object cannot be made to fail on demand from the browser.

Narrow/desktop: the list and home use the template's responsive shell; no layout of their own is
introduced in this stage, so no separate narrow-width journey is added.
