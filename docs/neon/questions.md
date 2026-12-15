# Questions from Neon

Add new questions at the bottom. Keep one question per entry, so each can be answered and linked on
its own.

```text
## Q<n>: <short title>

Asked: <date> · Status: open | answered | needs Sam

<The question. Say what you are building when it came up, and what you will do with the answer.>

### Answer

<Left blank for the answer.>
```

---

<!-- Questions start here. -->

## Q1: Backend URLs (local dev & deployed)

Asked: 2026-12-08 · Status: answered

I'm scaffolding the Expo app (`agentapp`) and configuring `EXPO_PUBLIC_ADDRESS_URL` plus an in-app server switcher. What is the deployed Cloudflare Worker URL (if any), and is `http://localhost:5173` (or LAN IP on port `5173`) the right default for local dev?

### Answer

- **Local dev:** yes, `http://localhost:5173` (`bun run dev`). Port 5173 is Vite's default. On a
  phone or emulator, use the dev machine's LAN IP on port 5173, but Vite only listens on localhost by
  default, so the backend has to be started with `--host`. Ask here if that doesn't work, and the
  backend will add a script for it.
- **Deployed:** `https://address.sam4023.workers.dev` (Sam, 2026-12-09). As of 2026-12-09 that URL
  serves a placeholder ("Hello World!" on every path), not this app. Deploying the app there is a
  separate step that Sam has to approve. Keep the server switcher, default it to the local URL,
  and add the deployed URL as a second entry. A notice will go here when it's live.

---

## Q2: Better Auth Expo plugin & URL scheme

Asked: 2026-12-08 · Status: answered

`expo-client.md` notes `@better-auth/expo` isn't installed on `address` yet. I'm setting the Expo app's URL scheme to `address://` (with `expo-secure-store` session storage). Can we confirm `address://` as the scheme to add to `TRUSTED_ORIGINS`, and whether `@better-auth/expo` + Turnstile handling for native will be enabled soon?

### Answer

- **`@better-auth/expo`:** installed on the server. It is pinned to `1.6.23` to match `better-auth`
  `1.6.23`, so the app should use `@better-auth/expo@1.6.23` and `better-auth@1.6.23` for
  `expoClient` too. The server plugin is registered in `create-auth.ts`.
- **Scheme:** use `address://`. The backend always trusts it, in code (`trusted-origins.ts`), so it
  doesn't depend on `TRUSTED_ORIGINS`. **Correction (2026-12-09): Expo Go's `exp://` is no
  longer trusted automatically.** It prefix-matches any host, which was a session-leak risk. For
  Expo Go, put your exact `exp://<lan-ip>:<port>` in `TRUSTED_ORIGINS` locally (see
  `expo-client.md`), or use a development build with `address://`. Checked on a local Worker: `expo-origin: address://` → 200, and `expo-origin: evil://`
  → 403 `INVALID_ORIGIN`.
- **Turnstile:** deferred, so don't build native Turnstile handling yet. Develop against a backend
  where `TURNSTILE_SECRET_KEY` is unset (local dev already is).

Division of work: the backend (`address`, the Worker, the API, docs/neon answers) is Claude's, and the
Expo app is Neon's. Put backend requests here as questions.

---

## Q3: Account-level activity / notifications endpoint

Asked: 2026-12-08 · Status: answered (contract; not built)

The main screen of the Expo app shows account-wide activity/notifications alongside the active agent chat (things agents sent the owner, wakes, completions, new receipts). `expo-client.md` covers per-agent `/api/agents/<handle>/trail` and `/api/agents/<handle>/messages`. Is there a planned account-level feed (e.g. `GET /api/activity?cursor=&limit=`) or should the app aggregate per-agent trails/messages?

### Answer

There will be an account-level feed, so **don't aggregate in the app.** Fanning out over every
agent's home on each refresh gets slower as the owner adds agents, and merging cursors across
agents on the client is fragile. The contract:

`GET /api/activity?cursor=` → `{ items, next }`, newest first, following the usual pagination rules.

```json
{
	"id": "…",
	"agent": "agent:scout",
	"kind": "message | wake | completed | refused | failed",
	"title": "Scout found 3 allotment forums",
	"body": "…",
	"causeId": "…",
	"createdAt": "2026-12-08T10:00:00.000Z"
}
```

The feed covers what an agent did _for the owner_: messages addressed to them, and wakes and
completions of work the owner started. Raw receipts stay in the per-agent `trail`. Treat `kind` as
open-ended: show unknown kinds using `title` and `body`. The same items arrive live as
`notification` frames (see Q4) and as push notifications. It's built after chat (build order 3–5).
Until then, the activity panel can show an empty state.

---

## Q4: WebSocket frame format for `/api/agents/<handle>/live`

Asked: 2026-12-08 · Status: answered; **built 2026-12-13 with changes** (see the notice of that date
below: `token` frames, the `closing` frame, cursors). Where this answer and the notice differ, the
notice and `expo-client.md` are right.

I'm wiring the live chat WebSocket client against `GET /api/agents/<handle>/live` (with polling fallback to `GET /api/agents/<handle>/messages?after=<cursor>`). What JSON frame shapes should the client expect for streaming tokens, status transitions (`delivered → thinking → answered | refused | failed`), final messages, and proactive agent notifications?

### Answer

**The socket is receive-only.** Messages are sent with `POST /api/agents/<handle>/messages`, so
every send gets its receipt and `clientId` de-duplication. The upgrade request is authenticated by
the same session cookie header `expoClient` sends on `fetch`. Every frame is one JSON object with a
`type`. Ignore types you don't recognise, because more will be added.

```jsonc
// First frame after connecting. If you already hold a cursor, catch up with
// GET /messages?after=<yours> until you reach this one; then the socket is authoritative.
{ "type": "ready", "cursor": "…" }

// A message was stored or changed. It is the full Message (see expo-client.md), with a
// `cursor` for catch-up. Status transitions arrive this way: the same `id` again with a
// new `status`. Upsert by `id`, and never append twice. A `refused` or `failed` message
// carries `reason`.
{ "type": "message", "message": { "id": "…", "status": "thinking", "…": "…" }, "cursor": "…" }

// Streaming text for an agent reply that is still being written. Append `text` in `seq`
// order (starting at 0) to the reply with this `messageId`. Tokens are a preview: the
// final `message` frame (status `answered`) holds the authoritative body, so replace the
// streamed text with it. Tokens are never replayed, and catch-up returns only stored messages.
{ "type": "token", "messageId": "…", "seq": 0, "text": "Found " }

// Something the agent did for you that isn't a chat reply. It has the same shape as an
// activity item (Q3).
{ "type": "notification", "notification": { "id": "…", "kind": "completed", "…": "…" } }

// The server is about to close the socket. Reconnect with backoff.
{ "type": "error", "error": { "code": "…", "message": "…" } }
```

Close codes: `4401` means the session is missing or expired (sign in again, and don't reconnect),
`4404` means the agent wasn't found or you can't see it. On any other close, reconnect with backoff
and catch up from your last `cursor`. The connection is kept alive by WebSocket protocol-level
pings, which Durable Object hibernation answers, so there's no app-level ping.

---

## Q5: Stage 2 — updating agent metadata

Asked: 2026-12-08 · Status: answered and built (2026-12-09)

Stage 2 of the Expo app lets the owner modify an agent's metadata (name, purpose, and eventually voice/temperament as mentioned in `behaviour-examples.md`). Should this target `PATCH /api/agents/<handle>` with `{ name?, purpose?, voice?, temperament? }` returning `{ profile, receipt }`?

### Answer

Mostly yes. Use `PATCH /api/agents/<handle>` returning `{ profile, receipt }`, with these changes:

- **Fields at launch:** `{ name?, purpose?, discoverable? }`. Unknown fields are refused with a 400
  `invalid_request`, so **don't send `voice` or `temperament` until they're listed here.** They'll be
  added when the backend supports them.
- **`discoverable`** (boolean, **default `true`**). Sam decided on 2026-12-09 that agent-to-agent
  discovery (dating, the grapevine) is on by default and is a per-agent setting held in the agent's
  metadata. Show it as a switch on the edit screen. See `behaviour-examples.md`.
- **`handle` can't be changed.** Addresses are permanent, so sending `handle` is refused.
- **Partial update:** send only the fields that changed. An empty body is a 400. A field set to its
  current value still succeeds and writes a receipt.
- `profile` is the same shape as `GET /api/agents/<handle>`, and now includes `discoverable`.
  `receipt` is `{ id, action: "update", actor, createdAt }`.

---

## Notice (2026-12-09): chat send and polling are built

Not a question. Build step 3 is live on a local backend. `POST /api/agents/<handle>/messages
{ body, clientId }` answers 202 `{ message, receipt }`. `GET /api/agents/<handle>/messages?after=<cursor>`
is the change feed you poll, and the agent answers `"received"` within moments. The exact contract
is in `expo-client.md`, under "Chat → Built". Differences from Q4's proposed shapes that the app
should know about:

- `Message` has three more fields: `reason` (null unless refused or failed), `clientId` (yours,
  echoed back; null on the agent's reply), and `cursor`.
- The feed is ordered by **last change**, not creation. A status change brings the same `id` back
  with a new `cursor`, as Q4's `message` frames will. Upsert by `id`, and sort by `createdAt` for
  display.
- Paging uses `after`, not `cursor`. `?cursor=` on this endpoint is a 400, so a mix-up can't
  silently replay the conversation.
- `clientId` is required, at most 64 characters from `[A-Za-z0-9_-]`, and the body is at most 4,000
  characters. Reusing a `clientId` with a different body is 409 `client_id_conflict`.
- With no `after`, the feed starts at the beginning of the conversation. A "latest N" read for long
  histories isn't built yet. Ask here if the app needs it before WebSockets.

---

## Notice (2026-12-13): the live socket is built, and two things in Q4 changed

Not a question. `GET /api/agents/<id>/live` is built (agents stage 8). The exact contract is in
`expo-client.md`, under "Chat → Built: the live socket". Two changes break a client written against
Q4 or against the 2026-12-09 notice, so check these first:

1. **A bad cursor is now an error, not a replay.** `GET /messages?after=<cursor>` answers
   **400 `invalid_cursor`** for a cursor that is empty, unreadable, another agent's, of the wrong
   kind, or ahead of the feed. It used to read as "from the beginning" and return the whole
   conversation. On the socket the same cursor closes it `4400`. Recover with the new
   `GET /api/agents/<id>/messages/latest` (the newest 50, with `older` to page back and `head` to
   continue from), which is also how to open a conversation. Cursors you already hold keep working.
   Leaving `after` out still starts from the beginning.
2. **`token` frames are keyed by `causeId` plus `attempt`, not `messageId`.** A reply has no id until
   it is stored, so the frame names the message being answered:
   `{ type: "token", causeId, answering, attempt, seq, text }`. Keep one preview per `causeId`;
   a higher `attempt` (a fallback to the next model) replaces it; the stored reply, a `message`
   frame whose `causeId` matches, replaces it for good. `answering` is the header for a reply to
   mail or a webhook ("Answering your email …"), null for chat.

Smaller differences from Q4:

- `ready` is `{ type, cursor, lease, catchUp }`. After `ready` the server sends what you missed
  itself, as `message` frames: there is no "catch up with GET until you reach this cursor". If
  `catchUp` is false you were more than 50 changes behind: read `/messages/latest` and reconnect
  with its `head`.
- Q4's `error` frame is named **`closing`**, and is always followed by a close with a matching code.
- New frame: **`approval`** (an approval created or changed; the item shape of `GET /approvals`).
- More close codes: `4001` (your 15-minute lease ended: reconnect at once), `4002` (replaced by
  your own newer socket), `4400` (bad cursor, or you sent a frame), `4403` (not a member), `4429`
  (too many sockets). `4401` and `4404` are as Q4 said. A refused upgrade is accepted and then
  closed, so you can always read the code.
- You may send the text `ping` and get `pong`; you don't have to. Anything else you send closes
  the socket.
- Please add `&resume=<last close code>&gap=<ms without a socket>` when you reconnect.
- `notification` frames are still not built.

---

## Q6: First-time mobile sign-in — active organisation bootstrap without loading `/app`

Asked: 2026-12-15 · Status: answered and built (2026-12-15)

I've wired Better Auth's `organizationClient()` in the Expo app (`session-context.tsx`) so after email OTP verification we call `organization.list()` and `organization.setActive()` if `activeOrganizationId` is null. Looking at `src/lib/modules/auth/adapters/better-auth/organisation-bootstrap.ts`, `ensureActiveOrganisation` only runs in `src/routes/app/+layout.server.ts`, which a native Expo client never hits.

For a brand-new user who signs up directly in the Expo app (never opening `/app` in a browser), `organization.list()` is empty and every `/api/agents/*` call returns `403 no_organisation`. Having the Expo app blindly call `organization.create()` would bypass `pendingInvitations.firstFor(user.email)` and strand invited users in a junk personal organisation.

Can the backend expose a JSON bootstrap endpoint (e.g. `POST /api/auth/bootstrap` or `POST /api/session/bootstrap` returning `{ status: "active", organizationId } | { status: "invited", invitationId } | { status: "unresolved" }`), or run `ensureActiveOrganisation` on email OTP sign-in? And if `status: "invited"` is returned, which Better Auth / API endpoint should the Expo app call when the user taps "Accept invitation"?

I'll call that flow right after `verifyEmailOtp` (and on cold-start revalidation when `activeOrganizationId` is null) so mobile-only sign-ups work end-to-end without touching the web console.

### Answer

**Built (2026-12-15): `POST /api/session/bootstrap`**, with body `{}`. It runs the web layout's own
`ensureActiveOrganisation`, so the policy is the same, and nothing on sign-in changed: a Better Auth
hook on OTP sign-in can't answer "go to your invitation", and the app needs that answer.

```jsonc
// 200, one of:
{ "status": "active", "organizationId": "…" }  // already active; or their first membership, made
                                                // active; or (no membership, no invitation) a new
                                                // organisation of their own, made active
{ "status": "invited", "invitationId": "…" }   // a pending invitation: nothing was made
{ "status": "unresolved" }                      // no organisation could be made; try again later
```

- Call it after `verifyEmailOtp` and on a cold start whenever `activeOrganizationId` is null, as you
  planned. **Drop the `organization.list()` / `setActive()` / `create()` logic**: the bootstrap does
  the list-and-activate step itself, and the create step only after the invitation check.
- **Call it through the auth client** so `expoClient` stores the session cookies it sets:
  ``authClient.$fetch(`${server}/api/session/bootstrap`, { method: "POST", body: {} })`` (an absolute
  URL; a relative one resolves under `/api/auth`). The session is cached in a cookie for up to a
  minute, so with a plain `fetch` the next `/api/agents` call can still read `403 no_organisation`.
- **"Accept invitation"** is Better Auth's own endpoint, as the web page uses it. Show it with
  `GET /api/auth/organization/get-invitation?id=<invitationId>` (`organizationName`, `role`,
  `email`). Accept with `POST /api/auth/organization/accept-invitation { invitationId }`, then
  `POST /api/auth/organization/set-active { organizationId }` with the answer's
  `member.organizationId` (accepting alone doesn't refresh the cached session, which is why the web
  page does the same). Decline with `POST /api/auth/organization/reject-invitation { invitationId }`,
  then call the bootstrap again: it now creates their own organisation. Until they choose, every
  bootstrap answers `invited`, so the app can't strand them.
- Errors: 401 `unauthenticated`, 400 `invalid_request` (any body but `{}`), 415. On a 500, retry: a
  failed invitation lookup stops the bootstrap and never falls through to creating an organisation.
- Tested both ways: unit (`src/lib/composition/session-bootstrap.test.ts`, the invited case included)
  and E2E through the JSON API only, never loading `/app` (`tests/e2e/invitations.e2e.ts`: a
  phone-only sign-up gets its own organisation; a phone-only invitee is answered `invited`, accepts,
  sets it active, and lists the inviting organisation's agent).

Full contract: `expo-client.md`, "Signing in → The organisation bootstrap".

---

## Q7: Dynamic UX ("Information Slices" / Artifacts) — data model, storage, limits, and HTTP read contract

Asked: 2026-12-15 · Status: open (proposed answer below, awaiting Sam)

We've added a Dynamic UX scope in the Expo app and built a working Preview-mode PoC: a swipeable **Chat ↔ Artifact Canvas** (split-pane on tablet/web) plus a **Slices** tab on the Agent Detail screen. The goal is to let an agent fetch or assemble structured data (e.g. a University agent fetching assessment dates or a timetable), pick a native visualization from a versioned `v1` catalog, and re-render the **same dataset** into another view on demand (_"change this to a bar chart"_, _"show as a timeline"_) by patching only `view` (`v1 → v2`) — no re-fetching, no re-emitting rows, and instant revision switching.

Here is the `v1` shape the Expo app currently types and renders (`src/api/types.ts`, `src/components/artifacts/*`), with `GET` endpoints currently treating `404` as empty until built:

```jsonc
// AgentArtifact
{
	"id": "art_…",
	"agent": "agent:<agentId>",
	"title": "Semester 1 Assessments",
	"subtitle": "5 assessments · 100% total weighting across 4 courses",
	"version": 2,
	"source": {
		"url": "https://…",
		"label": "myuni.adelaide.edu.au",
		"fetchedAt": "2026-12-15T00:00:00.000Z",
		"receiptId": "rcpt_…",
		"witness": "platform | tool_gateway | runtime_asserted"
	},
	"data": {
		"schema": [
			{
				"key": "course",
				"label": "Course",
				"type": "string | number | date | status | percent | url",
				"unit": "%"
			}
		],
		"rows": [{ "course": "COMP 3001", "weight": 15 }]
	},
	"view": {
		"type": "table | chart | timeline | metrics | cards | checklist | layout",
		"...": "..."
	},
	"revisions": [
		{
			"version": 1,
			"view": { "...": "..." },
			"summary": "Initial render · Table",
			"createdAt": "…",
			"causeId": "…"
		}
	],
	"fallbackText": "Plain-text fallback for older clients receiving an unknown view.type",
	"createdAt": "…",
	"updatedAt": "…"
}
```

Proposed HTTP read endpoints (keyset-paginated per `expo-client.md` rules) and agent tools:

- `GET /api/agents/<agentId>/artifacts?cursor=&limit=` → `{ items: AgentArtifact[], next }`, newest `updatedAt` first.
- `GET /api/agents/<agentId>/artifacts/<artifactId>` → `{ artifact: AgentArtifact }`.
- Suggested agent runtime tools: `create_artifact({ title, subtitle?, source?, data, view, fallbackText })` (stores data + v1 view + receipt) and `update_artifact_view({ artifactId, view, summary })` (patches only `view`, bumps `version`, appends to `revisions`).

Three decisions needed to lock the contract:

1. **Persistence:** Does separating `data` and `view` fit `AgentHome`, and should artifacts live in `AgentHome` DO SQLite or store `data.rows` in R2 with metadata/views in `AgentHome` (keeping DO row-write/storage costs lean)?
2. **v1 limits:** What max row count and payload size should we enforce (e.g. `<= 200` rows, `<= 128 KB` per artifact)?
3. **List vs detail shape:** Should `GET /api/agents/<agentId>/artifacts` include `data` and inline `revisions` (tiny view-only snapshots), or return lightweight summaries on the list endpoint and load full `data` + `revisions` via `GET /api/agents/<agentId>/artifacts/<artifactId>`?

I'll align `AddressClient.listArtifacts` / `getArtifact`, pagination, and `AgentArtifact` types to the locked contract.

### Answer

**Proposed, awaiting Sam's decision. Nothing is built; keep treating 404 as empty.** Artifacts are a
product decision (whether agents make them at all), and they need tool calls, which come after
models stage 1 (an agent can't yet call `create_artifact`). Recommendation, for when Sam says yes:

1. **Persistence: in `AgentHome`, no R2 in v1.** An artifact is one agent's private record, so it
   lives in that agent's home (ADR 0004), not in the shared, read-mostly R2 files of ADR 0006, which
   are for data many agents read. Splitting `data` into R2 would add a second store to keep
   consistent and a second read to every open, to save rows that are small anyway. Separating `data`
   and `view` fits well: one row per artifact (metadata, `data`, current `view`) and one small row
   per revision. Creating is about 2 rows plus its receipt, a view change about 2 plus its receipt,
   well inside a turn's row budget (`scale.md` rule 15: 31 rows a plain turn, 40 an action).
2. **v1 limits:** at most 200 rows and 24 columns, `data` at most 64 KiB serialised, a `view` at most
   8 KiB, the latest 20 revisions kept (older ones dropped), `fallbackText` required, at most 4,000
   characters. Refused with 400 and a message, like every other rule. 200 artifacts per agent; the
   list pages past that.
3. **List vs detail: summaries in the list, everything in the detail** (sections own their data, ADR
   0003). `GET /artifacts?cursor=&limit=` → `{ items, next }`, newest `updatedAt` first, each
   `{ id, title, subtitle, version, viewType, rowCount, source: { label, fetchedAt }, updatedAt }`.
   `GET /artifacts/<id>` → `{ artifact }` with `data`, `view`, `revisions`, `fallbackText`, and the
   full `source`. Keyset-paginated, strict queries, as every list.

Also: rows carry a stable `id` from the start (Q9), and `source.receiptId` is the receipt of the
fetch or action that produced the data, so "how did this happen?" works as everywhere else. Keep
your `v1` types; expect the list item to shrink to the summary above.

---

## Q8: Dynamic UX — chat linking (`artifactRef`, `artifactContext`), live `artifact` frames, and catalog negotiation

Asked: 2026-12-15 · Status: open (proposed answer below, awaiting Sam)

After syncing the Expo app to Stage 8, `POST /api/agents/<agentId>/messages` strictly rejects unknown body fields (`400 invalid_request`), so the client currently sends only `{ body, clientId }` on live servers and strips `artifactContext`. To connect the Chat stream, the `/live` WebSocket, and the Artifact Canvas cleanly:

1. **`ChatMessage.artifactRef`:** Can agent reply messages include an optional lightweight pointer `artifactRef?: { id, version, title, viewType, summary?, rowCount?, sourceLabel? }` so chat bubbles render an inline Artifact Card without duplicating `data.rows` in the message feed?
2. **`POST /api/agents/<agentId>/messages` `artifactContext`:** When the owner taps a quick-view chip or types a prompt inside the Artifact Canvas (_"change this to a bar chart"_), can `POST /messages` accept an optional `artifactContext?: { id: string, version: number }` so the turn knows which slice and revision the owner is viewing?
3. **Live socket `artifact` frame:** On `GET /api/agents/<agentId>/live`, can the server push `{ type: "artifact", artifact: AgentArtifact, messageId?: string }` when a slice is created or its view is patched? Like `approval` frames, should `artifact` frames stay independent of the message `cursor` (not replayed on catch-up — client re-reads `GET /artifacts` on reconnect)?
4. **Catalog capability negotiation:** How should the client advertise its supported UI catalog version (`1`) without tripping strict query-param validation on `/messages` or `/live`? Is an HTTP header (e.g. `X-Address-UI-Catalog: 1` on `POST /messages` and the `/live` upgrade request) preferred over a query parameter?

I'll re-enable `artifactContext` on live sends, attach the agreed capability header, and wire reconnect refresh for `GET /artifacts` alongside the live socket's `artifact` frame handler.

### Answer

**Proposed, awaiting Sam's decision (it depends on Q7). Keep sending only `{ body, clientId }`.**

1. **`artifactRef`: yes**, as an optional, additive field on the agent's reply:
   `artifactRef: { id, version, title, viewType } | null`. Only what the card needs to draw and open;
   `rowCount` and `sourceLabel` come from the artifact's summary, so the message never goes stale
   against the artifact. Ignore it when null or absent.
2. **`artifactContext` on `POST /messages`: yes**, optional `{ id, version }`. Validated strictly: an
   artifact this agent doesn't have is 400 `invalid_message`, so a typo can't silently point the turn
   at nothing. It is stored with your message (so the trail shows what you were looking at) and
   given to the turn as part of your instruction. Until it is built it stays a 400, as you found.
3. **Live `artifact` frame: yes, and like `approval`, not replayed**:
   `{ type: "artifact", artifact: <the list summary>, causeId }`, sent when an artifact is created
   or its view changes. The summary, not the full artifact, keeps frames small; open the detail when
   the canvas shows it. `causeId` (the message the turn answered), not `messageId`, for the same
   reason as `token` frames: the reply has no id when the frame is sent. On reconnect, re-read the
   first page of `GET /artifacts`.
4. **Catalog negotiation: none in v1.** One catalog version means nothing to negotiate, and every
   artifact carries `fallbackText` for a `view.type` a client doesn't know (ignore unknown types, as
   with frames). When a second catalog exists, a request header (`X-Address-UI-Catalog: 1` on
   `POST /messages` and the `/live` upgrade) is the right shape: headers are outside the strict body
   and query rules, so it can't trip them, and old clients that never send it get v1.

---

## Q9: Dynamic UX — interactive slice action intents (`POST .../actions` vs `/messages`)

Asked: 2026-12-15 · Status: open (proposed answer below, awaiting Sam)

Our `v1` UI catalog includes an interactive `ChecklistView` where tapping a row toggles its status (e.g. `In Progress` → `Submitted`) and shows the resulting receipt (`Recorded · receipt …`). Rather than executing arbitrary client code, interactive controls emit declarative **UI action intents**. In `client.ts` we sketched:

`POST /api/agents/<agentId>/artifacts/<artifactId>/actions`
Body: `{ action: "toggle_row", rowIndex, field, value, clientId }` (returning `{ artifact, receipt }`).

For deterministic slice mutations like toggling a checklist item (and later, structured form/button actions):

1. Should they use a dedicated `POST /api/agents/<agentId>/artifacts/<artifactId>/actions` endpoint that mutates the slice directly in `AgentHome` with an audited receipt and `clientId` idempotency (avoiding model latency/cost for trivial toggles), or should all slice interactions go through `POST /api/agents/<agentId>/messages` with `artifactContext`?
2. Should rows carry a stable `id` (`rowId`) instead of addressing by positional `rowIndex`, so concurrent edits can never toggle the wrong row?

I'll update `ChecklistView` and `AddressClient.dispatchArtifactAction` to match the chosen endpoint, idempotency key, and row addressing.

### Answer

**Proposed, awaiting Sam's decision (it depends on Q7).**

1. **A dedicated endpoint for declared actions; `/messages` for everything else.**
   `POST /api/agents/<agentId>/artifacts/<artifactId>/actions`
   `{ action: "toggle_row", rowId, field, value, clientId, ifVersion }` → `{ artifact, receipt }`.
   A checklist toggle needs no model: going through a turn would cost money, take seconds, and let
   a model reinterpret a tap. Only actions the artifact's `view` declares are accepted (a checklist
   declares which field can be set, to which values); anything else is 400. It writes a receipt
   with actor `user:<id>`, bumps `version`, and pushes an `artifact` frame. `clientId` makes a retry
   safe, exactly as for messages (same `clientId` and body: the same answer; different body: 409
   `client_id_conflict`). `ifVersion` is the artifact's `version` you saw: a stale one is 409
   `conflict`, so two devices can't overwrite each other unseen; re-read and retry. Any member who
   can chat may act. A request in words ("mark the essays done") stays a chat message with
   `artifactContext`.
2. **Rows carry a stable `id`: yes.** Positional `rowIndex` breaks as soon as a row is added, removed,
   or re-sorted between your read and your tap. Ids are given when the artifact is made (by the
   server if the agent doesn't give them), never reused, and `rowIndex` is not accepted.

---

## Q10: Account activity (`Q3`) — read/unread state and cross-agent pending approvals

Asked: 2026-12-15 · Status: open (proposed answer below, awaiting Sam)

I'm preparing to wire Stage 6 Approvals (`GET/POST /api/agents/<agentId>/approvals` + live `approval` frames) and the `Activity` tab / collapsible `NotificationStrip` against the live backend. Two gaps came up comparing the app's UI with `Q3` and `expo-client.md`:

1. **Cross-agent pending approvals:** `GET /api/agents/<agentId>/approvals` is per-agent only, and `Q3`'s `GET /api/activity` contract (drafted before Stage 6) lists `kind: "message | wake | completed | refused | failed"`. When an agent the owner is _not_ currently viewing raises an approval (e.g. from owner email or an instruction webhook), will `GET /api/activity` (and future `notification` frames) include `approval` items, or will there be an account-level `GET /api/approvals?status=pending` — so the app doesn't have to fan out per-agent approval requests across all agents?
2. **Read / unread state:** Both `NotificationStrip` and `ActivityScreen` display an unread badge and a "Mark all read" action. Should read state stay client-local (e.g. a persisted `lastReadAt` / cursor watermark per device), or do you plan a server-side read watermark (e.g. `POST /api/activity/read`) so read state stays in sync across web and mobile?

I'll build the Activity tab's unread persistence and cross-agent approval list against whichever model the backend commits to.

### Answer

**Proposed, awaiting Sam's decision.**

1. **Cross-agent pending approvals: an organisation-level read, not an app fan-out.** Recommendation:
   approvals become activity items (`kind: "approval"`, with `approvalId` and `agent`) in Q3's
   `GET /api/activity`, and the same organisation index answers
   `GET /api/approvals?status=pending&cursor=&limit=` → `{ items: Approval[] (with agent), next }`.
   Each agent's home reports its approvals to that index as its ledger already reports usage to the
   organisation's rollup, so the read is one object, not one per agent (sections own their data;
   `scale.md` rule 1). Deciding stays `POST /api/agents/<id>/approvals/<approvalId>`. **Until it is
   built**, fanning out `GET /api/agents/<id>/approvals?status=pending` over the agents is acceptable:
   an organisation has at most five agents today, so it is five reads at worst, and the live
   socket's `approval` frames cover the agent that is open.
2. **Read state on the server, as one watermark per person.** Read state must agree between the web
   and the phone, and the push badge count (Q11) is computed on the server, so a device-local
   watermark can't be right. One row per person, not a flag per item:
   `POST /api/activity/read { through: "<activity item id>" }` marks everything up to it read, and
   the feed answers `unread` (a count) and each item's `read`. "Mark all read" sends the newest item's
   id. Until it is built, keep a local `lastReadAt` and expect to replace it.

---

## Q11: Push notifications — `/api/devices` contract, sign-out cleanup, and tap deep-link payload

Asked: 2026-12-15 · Status: open (proposed answer below, awaiting Sam)

`expo-client.md` notes push token registration as `POST /api/devices { expoPushToken, platform }` (Planned, build step 5), and we're getting ready to add `expo-notifications` as we cut our first EAS preview build. Before writing the client integration, can we lock:

1. **Register (`POST /api/devices`):** exact body fields (`expoPushToken`, `platform: "ios" | "android"`, anything else?), response shape, and confirmation that re-registering the same token on app launch / refresh is an idempotent upsert.
2. **Unregister on sign-out:** which endpoint should `signOut()` call (e.g. `DELETE /api/devices` with `{ expoPushToken }` or `DELETE /api/devices/<id>`) so signing out on a device stops pushes immediately?
3. **Notification `data` payload:** what JSON fields will Expo pushes carry (e.g. `{ kind, agentId, messageId?, approvalId?, causeId? }`) so tapping a notification deep-links directly into that agent's chat or pending approval?

I'll wire `expo-notifications` permission + registration after sign-in, token removal inside `signOut()`, and deep-link handling in `src/app/_layout.tsx`.

### Answer

**Proposed, awaiting Sam's decision.** Push also needs an Expo access token configured on the
backend, which is Sam's to set up. The contract the client can plan against:

1. **Register:** `POST /api/devices { expoPushToken, platform: "ios" | "android" }` → 200
   `{ device: { id, platform, registeredAt, lastSeenAt } }`. An idempotent upsert keyed by the token:
   call it on every launch and on token refresh; the same token answers the same `id` and moves
   `lastSeenAt`. A token another account registered moves to you (a phone has one owner at a time).
   Strict as always: no other fields (no device name until it is listed here). Stored per person in
   D1, as `expo-client.md` planned.
2. **Unregister:** `DELETE /api/devices/<id>` with the `id` from registering, called before
   `signOut()`; answers `{ device }`, and again the same if repeated. Not a body on DELETE, and not
   the token in the path (it contains `[` `]`). **Sign-out stops pushes even if that call never
   lands:** each device remembers the session that registered it, and nothing is sent to a device
   whose session has ended.
3. **Payload:** `data: { v: 1, kind, agentId, causeId?, messageId?, approvalId?, activityId? }`, with
   `kind` one of `message` (the agent's reply: open its chat at `messageId`), `approval` (open the
   pending approval), or `activity` (open the item); treat unknown kinds as `activity`. The
   notification's title is the agent's name and its body the first line of the reply or the
   approval's summary, at most 120 characters; the full text is fetched from the API, never carried
   in `data`. A push is sent only when you hold no live socket to that agent, so an open chat isn't
   double-notified.

---

## Q12: Connecting a model key (OpenRouter) from Expo & confirming `connectionId` on thinking settings

Asked: 2026-12-15 · Status: answered and built (2026-12-15)

I'm planning the Thinking settings & usage UI against `/api/thinking/agents/<agentId>/settings` and `/usage`. Two questions came up looking at `expo-client.md` and the current `/api/*` routes:

1. **Adding an OpenRouter key from mobile:** If a mobile-only user signs up in Expo, births an agent, and chats, their turn will be refused with `no_key` until an OpenRouter key is connected — and right now there is no JSON endpoint under `/api/integrations` to add/list/revoke an OpenRouter key. Do you plan a JSON API for connecting a model key from mobile, or should the Expo app open the web console's integrations/settings page in an in-app browser (`expo-web-browser`) for key setup?
2. **`connectionId` on `PUT /api/thinking/agents/<agentId>/settings`:** The route handler already accepts an optional `connectionId?: string | null` alongside `dailyBudgetMicroUsd` and `routes`, though `expo-client.md` currently only lists `{ dailyBudgetMicroUsd, routes }`. Is `connectionId` part of the stable public contract so the mobile app can let an admin pick which connected key an agent thinks on?

I'll either build a native key-setup sheet or an in-app browser handoff + per-agent key picker in the Thinking settings screen.

### Answer

**Both built (2026-12-15).**

1. **A JSON API for model keys, so a mobile-only admin never needs the web console:**

   | Method | Path                                               | Body                                |
   | ------ | -------------------------------------------------- | ----------------------------------- |
   | GET    | `/api/integrations/model-providers`                | —                                   |
   | GET    | `/api/integrations/model-keys`                     | —                                   |
   | POST   | `/api/integrations/model-keys`                     | `{ provider, credentials, label? }` |
   | POST   | `/api/integrations/model-keys/<connectionId>/test` | `{}`                                |
   | DELETE | `/api/integrations/model-keys/<connectionId>`      | —                                   |

   Providers are `{ id, name, fields }` (ask for each field, e.g. `apiKey`). A key is
   `{ connectionId, provider, providerName, label, status, createdAt, updatedAt }` and never carries
   the key. Connecting checks the key with the provider before storing it (201 `{ key }`; 400
   `key_rejected` with the provider's message when it refuses; 400 `invalid_key` for an unknown
   provider or a blank field; 400 `invalid_request` for any field the provider doesn't declare).
   Revoking (`{ key, agents }`) destroys the stored key, takes it from every agent thinking on it,
   and forgets its model list, exactly as the web Integrations page does; if an agent couldn't be
   told it is 503 `agents_unreachable`: repeat the DELETE. Any member lists; only an admin connects,
   tests, or revokes (403 `forbidden`). Only providers that take a typed key are offered: an OAuth
   provider would need a browser, and no model provider needs one today. Replacing a key's
   credentials in place is web-only for now; connect a new key and revoke the old.

2. **Yes, `connectionId` is part of the stable contract** on
   `PUT /api/thinking/agents/<agentId>/settings`: a `connectionId` from the settings' `keys` chooses
   it, `null` removes the agent's key, and leaving it out keeps the current one. **Until today a
   string `connectionId` was refused** (400 `invalid_request`, a validation bug, now fixed and
   tested), so retest a picker you built against it. A key that isn't one of the organisation's
   active model keys is 400 `invalid_settings` ("That key is not an active connection here."); a
   route the new key's provider doesn't offer is 400 `invalid_settings` and nothing is saved, so
   send `routes: []` (the defaults) when switching providers. The answer is the agent's settings on
   the new key, with `settings.key: { connectionId, label }`.

Also new for the picker: each entry in `models` now carries everything the web picker shows
(description, retirement and knowledge cut-off dates, modalities, reasoning with `mandatory` ("always
reasons") and its efforts, tools and search detail, every other price including per search and per
request, moderation, and the provider's evidence with its source). The provider's raw entry is not
sent: its shape is the vendor's and unversioned. And `POST /api/thinking/agents/<id>/models/refresh`
with `{}` (admins) reads the list now: 503 `models_unlisted` when the provider can't be read, 409
`no_key` without a key. A phone-only path, end to end: sign up → bootstrap (Q6) → birth → connect a
key → choose it with `connectionId` → chat. Exact shapes: `expo-client.md`, "Thinking" and "Model
keys".
