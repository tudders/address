# Agents — session handover, stage 8 build

Written 2026-12-13 by the coordinating session, for a fresh session with no memory of this one. It
says where the work stopped and what to do first. The design is in [`docs/`](docs/plan.md); what
stage 8 built, measured, and left open is in [`../recall/handover.md`](../recall/handover.md), which
is the document to build recall from.

## Where it stopped

**Stage 8 (live chat) is built, proven on preview, and committed locally** on
`feature/agents-and-places`, as the commit after `177a720` ("… (agents stage 8)"). Nothing is
pushed and nothing from stages 4–9 is deployed. The working tree was clean at the end, apart from
the untracked `.claude/worktrees/` folder.

Proof, as the proof workstream reported it (its numbers are in [`docs/plan.md`](docs/plan.md),
"Measurements"):

| Gate                           | Result                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------- |
| Unit                           | 110 files, 1,403 tests, default and with `SCAN_GUARD=full`                                        |
| `bun run check`, lint          | 0 errors, 0 warnings; lint clean, `architecture:check` included                                   |
| E2E                            | Five full runs green, no flakes (72 tests; `agent-live.e2e.ts` has 10)                            |
| Browser, on preview            | One document request plus one socket on first load; 0 requests from an idle chat in 608 s         |
| Rows per turn                  | Unchanged: plain 31, forum 40, waiting 39, mail 31. Sockets, streaming, and the new reads write 0 |
| Socket through SvelteKit       | Works on preview with the route as built; the `handle` fallback was not needed                    |
| **Socket under `bun run dev`** | **Does not open.** Vite never hands the upgrade to SvelteKit, so the chat polls in dev            |
| **A real streamed model call** | **Not run.** There is no key; the OpenRouter stream fixture is hand-built                         |

## What the coordinator changed outside the builders

1. **Same-origin check on the socket upgrade** (`src/lib/composition/live.ts`, `upgradeLive`): a
   handshake whose `Origin` is present and is not the request's own origin is refused
   `403 forbidden_origin`, as plain HTTP, before any read. Raised by the automated security review
   (the session is a cookie; browsers apply no same-origin rule to WebSocket handshakes). Proven on
   preview; it cannot be exercised in dev.
2. **A removed member loses the organisation on their sessions** (Sam's decision;
   `src/lib/modules/auth/adapters/better-auth/create-auth.ts`, `activeOrganisations`). Better Auth
   1.6.23 clears the active organisation only for someone who removes themselves, so a member an
   admin removed kept HTTP access. `afterRemoveMember` now clears it from each of their sessions that
   has it active, before their sockets close. Proven in `agent-live.e2e.ts` and in the browser. It
   binds once the 60-second session cookie cache lapses: inside that minute a reload still renders
   the conversation.

## Sam's decisions this session

- Close the removed-member HTTP gap in stage 8 (done).
- Commit stage 8 once the proof passed (done; that authorisation covered this one commit only, not
  a push, a pull request, a deploy, or any later stage).

## Open, for Sam

1. **Five pages answer 500 once to a session with no organisation:** `agents`, `places`,
   `integrations`, `diagnostics`, and `settings/thinking`. A removed member can now reach that state,
   so their first click after removal can show an error; the second request works. The agent page
   had the same line and was fixed in stage 8 (`src/routes/app/agents/[agent]/+page.server.ts`
   falls back to the layout's organisation). Recommendation: give the five pages the same one-line
   fix, with the removed-member journey as the test. Small, and worth doing before recall.
2. **The socket in dev.** Accept polling under `bun run dev`, or allow a change to how dev runs
   (`workers/**` or the Vite setup, which needs Sam's OK). Recommendation: accept polling in dev;
   `preview` is where live chat is exercised.
3. **Push the branch and open the pull request** to `main` (needs OK).
4. **Deploy.** Before any deploy, each with Sam's OK: D1 migrations `0013` and `0014` remotely, the
   Queue `address-turns`, and the Analytics Engine dataset `address_meters`. After the first deploy,
   the `live` meter's `resumeCode` is stage 10's trigger and `firstTokenMs` decides the ledger fold.

## What to do first in a fresh session

1. `git log -3` and `git status`: confirm the stage 8 commit is there and the tree is clean.
2. Read [`../NEXT.md`](../NEXT.md), then [`../recall/handover.md`](../recall/handover.md).
3. Ask Sam about open item 1 (the five pages), then start recall R1 from
   [`../recall/docs/`](../recall/docs/plan.md). The order after stage 8 is R1, then R2, then stage 10
   (Sam, 2026-12-12). R1 takes home migration 11 and needs the `address-extract` Queue.

## Working in this repo

- **Where the transcripts are.** The December 12 build sessions were run from the parent folder, so
  their transcripts are under `~/.claude/projects/C--Users-sam-Desktop-DEV/`, not the `address`
  project. This session ran from `address`. Read the repository's handovers first; they are the
  record.
- **Building with agents.** Sam asked for the stages to be built with agents. Builders share one
  working tree with disjoint file ownership (the plan's "Workstreams" table), contracts first, proof
  last. Only the proof workstream starts a server, and no builder commits, deletes, or installs.
- **Confirm first** (Sam's standing rules): commits, pushes, deletions, dependency changes, deploy
  and environment files. Never push to `main`.
- A hook may block the Read tool on code files; use the codebase-memory MCP, or `cat`.
- Python on Windows writes CRLF unless files are opened with `newline=''`.
- vitest leaves `miniflare-*` temp folders that once filled the drive; the global teardown removes
  them. Do not run the full suite more often than needed.
- Stop every wrangler and workerd for this repo before restarting the preview; a second
  `preview:e2e` can half-delete `.svelte-kit-output`. The Playwright MCP browser keeps its profile:
  sign out before a fresh check.
