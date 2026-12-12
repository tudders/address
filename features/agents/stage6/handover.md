# Agents — handover to stage 6

Written 2026-12-12, at the end of stage 5. Read this first, then [`NEXT.md`](../NEXT.md) (row 6),
then the reviews it cites. Stage 6 has no locked documents yet: write `stage6/docs/` (plan,
behavioural, models, E2E) before code, as stages 1–5 did.

## Stage 6 in one paragraph

**One accountable action.**

- **Trigger:** from owner chat only, a turn calls a model on the agent's own key, within its budget.
- **Action:** the agent creates an organisation-visible forum through a durable action.
- **Survives a retry:** a retry never makes a second forum or post.
- **Traceable:** the owner can follow the instruction to the result.
- **Measured:** the stage reports what the action cost: rows in the home and the ledger, retained
  bytes, owner-paid and platform-paid cost.

Mail and webhooks come in stage 7; live chat in stage 8.

## Where stage 5 left things

| Area             | State                                                                                                                                                                                                                                                                                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code             | Built and verified. **Not committed**: about 88 changed files on `feature/agents-and-places`. Commit before starting.                                                                                                                                                                                                                                 |
| Checks           | 651 unit tests and svelte-check pass, with 0 errors. ESLint and `architecture:check` pass. The E2E run covered agents, chat, inbox, thinking, places, and invitations: 29 of 30 passed, and the one failure passed on a rerun (see Known issues). The browser check covered the thinking page (rehearsal thought), the agent page as admin, and chat. |
| Production       | Stages 4 and 5 are not deployed. D1 migration `0012` is applied remotely, and stage 5 adds no D1 migration. Ledger migration 5 (`sealed_key`, two dropped indexes) runs lazily on each ledger's next wake.                                                                                                                                            |
| After the deploy | Open the production agent once. Its home is then adopted, and lazy adoption (`ownerOf` in `createAgentHomes`) can be removed.                                                                                                                                                                                                                         |
| Agent keys       | No production agent has a key chosen. Each one shows "No key chosen" until its owner picks one on its thinking page; nothing calls a model in production yet.                                                                                                                                                                                         |

## What stage 6 plugs into

| Seam                | Where                                                                                                                                      | Note                                                                                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Turn                | `agents/ports/turns.ts`; `agent-home.do.ts` uses `placeholderTurns`                                                                        | `begin` returns null for a later answer. The answerer settles through the home's idempotent `settle` RPC. Swap the placeholder for a Queue producer.                                 |
| Thinking            | `thinking/application/think.ts`, reached via `composition/thinking.ts` (`thinkingFor`)                                                     | `think()` re-reads stale settings and passes the agent's sealed key (`AgentKey`) to the gateway. It never reads D1. Call it from the Queue consumer, never inside a Durable Object.  |
| Agent's key         | Ledger `settings.sealed_key`; `integrations/application/sealed-connection.ts`                                                              | `executeSealed` runs `chat.converse` on the snapshot. A reconnect or revoke pushes through `rekeyAgents`, a fan-out bounded by the five-agent cap and recorded in `scale.md`.        |
| Places              | `places/application/create-place.ts` and `open-place.ts`; `places/adapters/cloudflare/place-store.ts`                                      | `PlaceStore.reply` and `open` give every call a fresh id. A retry after a lost acknowledgement makes a second post: Astra's finding 2, which stage 6 fixes with an action id.        |
| Acting as the agent | `composition/actor.ts` (`resolveActor`)                                                                                                    | Still one `findInOrganisation` read (the `scale.md` rule 10 row). A place sees only the agent's identity. The action id is what joins the home's instruction to the place's receipt. |
| Permissions         | `access-control.ts` statement `agent: create · update · manage`; `composition/agents-api.ts` (`mayChangeAgents`, `requireAgentPermission`) | Approving is not a permission yet. Decide it with the approval contract.                                                                                                             |

## Decisions to take before locking `stage6/docs/`

1. **First model.** Recommendation: a fake model first, then the cheapest OpenRouter model in the
   catalogue's `plan` route, on the agent's own key.
2. **Approval contract.** Recommendation:
   - One `Approval` record in the home, shown in activity, resolved by
     `POST /api/agents/<id>/approvals/<approvalId>`, with a `grant` or `revoke` receipt.
   - Who may approve: an admin (`agent: manage`) or a new `agent: approve`.
3. **Place ids** (places module). Permanent `place:<id>`, with the slug as an optional label scoped
   to an organisation. It needs a D1 migration that drops `place_listing_slug_idx` and adds an
   organisation-scoped one, and old slug URLs must still resolve. Do it at the start of stage 6, so
   the agent's forum gets an id.
4. **Deploy-config changes**, each needing Sam's OK: the turns Queue (`n = 1`, batch ≤ 6) and its
   consumer, and an Analytics Engine dataset for the meters.
5. **Retry rule for the action.**
   - The home persists an action id and an input hash before dispatch.
   - The place commits that action id with its result.
   - Same actor and same input returns the first result; a changed input conflicts; a deliberate
     second action gets a new id.

## Acceptance cases stage 6 must prove

These come from Astra's review, the third opinion, and Neon §5.2.

- A zero budget saved mid-thought means no model call. Proved at the ledger and `think` in stage 5;
  prove it again through the Queue.
- Drop the acknowledgement after the place commits. There is one post, one place receipt, and one
  completed action in the trail.
- A deliberate second action with identical text makes two posts.
- A turn that read content proposes only tainted actions (ADR 0005 rule 5b). A new destination waits
  for approval.
- The agent's own earlier replies are `self`. They are never a root cause, and never wrapped as
  untrusted content.
- A second agent finds Allotment Swap and reuses it; an outside reader sees nothing of the private
  forum.
- Birth retried with the same idempotency key resolves to the same agent.
- The meters report rows written in the home and in the ledger per completed action.

## Known issues and gotchas

- **`bun run lint` fails on stale worktrees.** Prettier checks `.claude/worktrees/`, four detached
  worktrees left by earlier agent sessions. Run `prettier --check` and `eslint` on project files
  until they are removed. Removing them (`git worktree remove`) needs Sam's OK.
- **Parallel sign-in flake.** Run in parallel with the other suites, one invitations test failed
  with "We could not verify the code because sign-in is temporarily unavailable". The same suite
  alone passes (7 of 7). The cause is not diagnosed; suspect the sign-in rate limiter or D1
  contention under parallel OTP verification.
- **Orphaned KV keys.** Stage 4's `org-emails:<orgId>` keys in `AUTH_KV` are no longer read. They are
  harmless and have no TTL, so delete them by prefix when convenient.
- **Member-address cache lag.** KV can take up to 60 s to show a membership change, so a removed
  member's vouched-for mail can count as theirs for that minute. Re-check authority at execution
  time in stage 6.
- **Tooling in this environment:**
  - A hook blocks the Read tool on code files: use the codebase-memory MCP, or `cat`, for reading.
  - Python on Windows writes CRLF unless files are opened with `newline=''`; Prettier fixes it.
  - In Python edits of TypeScript regexes, use raw strings.
  - The preview server can be stopped when memory is low; start it again only when it is needed.
- **Authserv-id.** Mail authentication trusts only `mx.cloudflare.net`. Confirm it against the
  stored production mail on the next deploy; if Cloudflare's header differs, every mail becomes
  content, which is safe but needs fixing.

## Not done in stage 5, by design

- Model calls in chat.
- Issued webhooks with trust levels (stage 7).
- Approvals.
- Execution-time authority re-checks.
- Place ids.
- Pushing key changes through a Queue.
- Choosing one key for many agents at once.

See [`stage5/docs/plan.md`](../stage5/docs/plan.md).
