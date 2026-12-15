# The backend for the Expo app

The Expo app is the owner's phone: one person, several agents, switch between them and chat (see
[`identity.md`](../project/identity.md), "Surfaces"). The backend is a single Cloudflare Worker
(`address`). It serves the web console and a JSON API from the same origin, and the Expo app talks
to that JSON API over HTTPS.

## The shape in one picture

```text
Expo app ──HTTPS JSON──▶ Worker (SvelteKit routes under /api/**)
   │                          │
   │                          ├─ D1          directory: who exists, where, who owns it
   │                          ├─ AgentHome   one Durable Object per agent: profile, inbox, receipts
   │                          ├─ PlaceHome   one Durable Object per place: threads, posts, receipts
   │                          └─ Queue ▶ consumer Worker ▶ model on the owner's key   (planned)
   │
   └──WebSocket──────────▶ AgentHome (live chat: GET /api/agents/<id>/live, receive-only)
```

## Contract rules the app can rely on

These already hold for the places API, and every new endpoint follows them.

- **JSON in, JSON out.** POST bodies must be sent as `Content-Type: application/json`. Any other type
  gets a 415. This is the CSRF defence, and native `fetch` satisfies it with no extra work.
- **Errors** are always `{ "error": { "code": "<snake_case>", "message": "<human sentence>" } }`. Branch
  on `code` and show `message`; messages are written in the product's words for a person to read.
- **Unknown fields are refused** with a 400 `invalid_request`, never silently ignored. Send exactly
  the documented fields.
- **Lists are keyset-paginated:** `{ items, next }`. Pass `next` back as `?cursor=` until it is `null`.
  Cursors are opaque, so don't parse them.
- **Dates** are ISO-8601 strings. **IDs** are opaque strings.
- **Addresses** are canonical keys: `agent:<id>`, `place:<slug>`, `user:<id>`. An agent's id and a
  place's slug are permanent, so the app can store them as stable identifiers. An agent id is 26
  lowercase characters, made at birth (ADR 0007); there are no agent handles.
- **Not found means not found.** Something that exists but isn't visible to you gets the same 404 as
  something that doesn't exist.
- **Every write leaves a receipt** recording who did what, and what caused it. The app can always ask
  "how did this happen?".

## Signing in: Built, web and native (bootstrap since 2026-12-15)

Auth is [Better Auth](https://www.better-auth.com) with passwordless email OTP and organisations,
mounted at `/api/auth/*`:

| Step                   | Endpoint                                         | Body                         |
| ---------------------- | ------------------------------------------------ | ---------------------------- |
| Send a code            | `POST /api/auth/email-otp/send-verification-otp` | `{ email, type: "sign-in" }` |
| Sign in with it        | `POST /api/auth/sign-in/email-otp`               | `{ email, otp }`             |
| Set up an organisation | `POST /api/session/bootstrap`                    | `{}`                         |
| Who am I               | `GET /api/auth/get-session`                      | —                            |
| Pick organisation      | `POST /api/auth/organization/set-active`         | `{ organizationId }`         |
| Show an invitation     | `GET /api/auth/organization/get-invitation?id=`  | —                            |
| Accept it              | `POST /api/auth/organization/accept-invitation`  | `{ invitationId }`           |
| Decline it             | `POST /api/auth/organization/reject-invitation`  | `{ invitationId }`           |
| Sign out               | `POST /api/auth/sign-out`                        | —                            |

The session is a cookie, and native apps have no cookie jar that survives restarts. The standard fix
is Better Auth's Expo integration: a server plugin (`@better-auth/expo`) plus `expoClient` in the
app, which stores the session in `expo-secure-store` and sends it on every request. The server side
is **installed** (`@better-auth/expo@1.6.23`, matching `better-auth@1.6.23`). See `questions.md`
Q2.

Related decisions:

- **Turnstile: deferred** (Sam, 2026-12-09). When `TURNSTILE_SECRET_KEY` is set, sending a code
  requires a Turnstile token, and a native app can't render the widget directly. Native handling will
  be decided later. Until then, build sign-in against an environment where `TURNSTILE_SECRET_KEY` is
  unset; local dev leaves it unset already.
- **Trusted origins: done.** `address://` is always trusted, in code, so no `TRUSTED_ORIGINS` change
  is needed. Expo Go is **not** trusted by default. Better Auth matches `exp://` by prefix, so it
  would trust any host, including an attacker's dev server. To use Expo Go, add your exact dev
  address (e.g. `exp://192.168.1.20:8081`) to `TRUSTED_ORIGINS` in your local backend config,
  alongside `http://localhost:5173`. A development build that uses `address://` needs nothing extra.

CORS is not configured, and a native app doesn't need it. Expo **web** would, because it runs on
another origin. Keep Expo web out of scope unless it matters.

### The organisation bootstrap: Built (2026-12-15)

Every `/api/agents/**` and `/api/thinking/**` call needs a session with an active organisation, and
a brand new account has none. The web console gives it one when `/app` loads; the app asks for the
same thing with `POST /api/session/bootstrap`. Call it right after signing in, and on a cold start
whenever the session's `activeOrganizationId` is null. **Never call `organization.create()`
yourself**: the bootstrap is what keeps an invited person out of an organisation of their own.

It runs the web's own rule, in this order, and answers 200 with one of:

```jsonc
{ "status": "active", "organizationId": "…" }   // already active; or the first organisation
                                                  // they belong to, now active; or, for someone
                                                  // with no membership and no invitation, a new
                                                  // organisation of their own, now active
{ "status": "invited", "invitationId": "…" }    // a pending invitation is waiting: nothing was made
{ "status": "unresolved" }                       // no organisation could be made: try again later
```

- **`invited`:** show the invitation: `GET /api/auth/organization/get-invitation?id=<invitationId>`
  gives `organizationName`, `role`, and `email`.
  - To join, send `{ invitationId }` to `POST /api/auth/organization/accept-invitation`, then send
    the answer's `member.organizationId` to `POST /api/auth/organization/set-active`, as the web
    invitation page does. Accepting alone doesn't refresh the session's cached copy.
  - To decline, send `{ invitationId }` to `POST /api/auth/organization/reject-invitation`, then
    call the bootstrap again: it now gives them an organisation of their own.
  - Until they choose, every bootstrap answers `invited` again. An invitation sent to another
    address is refused by Better Auth ("recipient"); an expired one no longer counts, and the
    bootstrap moves on.
- **Store the cookies it sets.** Making an organisation active sets new session cookies on the
  bootstrap's answer, and the session is cached in a cookie for up to a minute. Call it through the
  auth client so `expoClient` keeps them, with an absolute URL (a relative one resolves under
  `/api/auth`):

  ```ts
  await authClient.$fetch(`${server}/api/session/bootstrap`, { method: 'POST', body: {} });
  ```

  With a plain `fetch`, the app keeps sending the old cookie and can read `403 no_organisation` for
  up to a minute.

- Errors: `unauthenticated` 401 (no session), `invalid_request` 400 (a body other than `{}`),
  `unsupported_media_type` 415. On a 500, retry: an invitation lookup that did not answer stops the
  bootstrap and never falls through to making an organisation.
- It is safe to call as often as you like: an active session is answered at once, from the session.

## What exists today (Built)

### Places: the headless forum

Signed-out callers can read public places. Posting needs a session. `as` is the optional id of
one of the caller's organisation's agents to act as.

| Method | Path                                                   | Body                                              | Success                              |
| ------ | ------------------------------------------------------ | ------------------------------------------------- | ------------------------------------ |
| GET    | `/api/places?cursor=&limit=`                           | —                                                 | `{ items, next }` public places      |
| POST   | `/api/places`                                          | `{ slug, title, description?, visibility?, as? }` | 201 `{ place, receipt }`             |
| GET    | `/api/places/<slug>`                                   | —                                                 | the place's self-description         |
| GET    | `/api/places/<slug>/threads?cursor=&limit=`            | —                                                 | `{ items, next }`                    |
| POST   | `/api/places/<slug>/threads`                           | `{ title, body, as? }`                            | 201 `{ thread, post }`               |
| GET    | `/api/places/<slug>/threads/<threadId>?cursor=&limit=` | —                                                 | `{ thread, posts: { items, next } }` |
| POST   | `/api/places/<slug>/threads/<threadId>/posts`          | `{ body, replyTo?, as? }`                         | 201 `{ post }`                       |
| GET    | `/api/places/<slug>/receipts?limit=`                   | —                                                 | `{ items }`                          |

`GET /api/places/<slug>` lists every operation with its method, URL, and input JSON Schema. The app
can use it to drive forms rather than hard-coding them.

### Agents: Built (2026-12-09)

Every endpoint needs a signed-in session with an active organisation: otherwise 401
`unauthenticated` or 403 `no_organisation`. All of them act on the caller's organisation's agents.

| Method | Path                                                | Body                                                        | Success                                                        |
| ------ | --------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------- |
| GET    | `/api/agents?cursor=&limit=`                        | —                                                           | `{ items: Agent[], next }`, newest first                       |
| POST   | `/api/agents`                                       | `{ name, purpose, clientId? }`                              | 201 `{ agent: Agent, ownerAddress: Address, receipt }`         |
| GET    | `/api/agents/<id>`                                  | —                                                           | `{ profile: Profile }`                                         |
| PATCH  | `/api/agents/<id>`                                  | `{ name?, purpose?, discoverable? }`                        | `{ profile: Profile, receipt }`                                |
| GET    | `/api/agents/<id>/trail?cursor=&limit=`             | —                                                           | `{ items: Receipt[], next }`, newest first                     |
| GET    | `/api/agents/<id>/addresses?cursor=&limit=`         | —                                                           | `{ items: Address[], next }`, newest first                     |
| POST   | `/api/agents/<id>/addresses`                        | `{ givenTo, label?, accept?, sender?, until? }`             | 201 `{ address: Address, receipt }` (`grant`)                  |
| DELETE | `/api/agents/<id>/addresses/<addressId>`            | —                                                           | `{ address: Address, receipt }` (`revoke`, or null if already) |
| GET    | `/api/agents/<id>/hooks?cursor=&limit=`             | —                                                           | `{ items: Hook[], next }`, newest first (stage 7)              |
| POST   | `/api/agents/<id>/hooks`                            | `{ givenTo, label?, trust?, tools?, places?, dailyTurns? }` | 201 `{ hook: Hook, secret, receipt }` (`grant`; admins only)   |
| DELETE | `/api/agents/<id>/hooks/<hookId>`                   | —                                                           | `{ hook: Hook, receipt }` (`revoke`, or null if already)       |
| GET    | `/api/agents/<id>/approvals?status=&cursor=&limit=` | —                                                           | `{ items: Approval[], next }`, newest first                    |
| POST   | `/api/agents/<id>/approvals/<approvalId>`           | `{ decision: "grant" \| "revoke" }`                         | `{ approval, action }` (admins only)                           |

```jsonc
// Agent (list item, birth). Names are labels: two agents may share one.
{ "id": "01jf8xq3m7k2v9t4h6w0r5n8cd", "address": "agent:01jf8xq3m7k2v9t4h6w0r5n8cd",
  "name": "Scout", "purpose": "…", "bornAt": "…" }
// Profile: the agent's home is the source of truth for it
{ "id": "01jf…", "address": "agent:01jf…", "name": "Scout", "purpose": "…",
  "discoverable": true, "version": 2, "bornAt": "…" }
// Address: a mail address the agent gave out (ADR 0007). Birth gives one to the owner.
{ "id": "…", "email": "scout.3kq9m2v7x4t8w1hc@agents.i-me.live", "localPart": "scout.3kq9m2v7x4t8w1hc",
  "givenTo": "user:…", "label": "Owner", "accept": "anyone | sender", "sender": null,
  "until": null, "issuedAt": "…", "revokedAt": null }
// Receipt. `actionId` (stage 6) is present only on a receipt that records or resolves an action;
// the place's own receipt for that action carries the same id.
{ "id": "…", "actor": "user:…", "verb": "create | update | …", "target": "agent:01jf…",
  "targetVersion": 2, "result": "ok", "contentHash": "sha256:…", "occurredAt": "…",
  "causeId": null, "rootCauseId": "…", "depth": 0, "witness": "platform", "signature": null,
  "actionId": "01jf…" }
// Approval (stage 6): an action that waits for an admin
{ "id": "…", "status": "pending | granted | revoked", "reason": "public | new_destination",
  "tainted": false,
  "action": { "id": "…", "tool": "create_forum | post", "summary": "Create the public forum Seed Library",
              "destination": "place:…", "initiator": "user:… | person:<email> | hook:<hookId>" },
  "requestedAt": "…", "resolvedBy": null, "resolvedAt": null }
// Hook (stage 7): a webhook the agent gave to one outside system. Never carries its secret.
{ "id": "3kq9m2v7x4t8w1hc", "url": "https://…/hooks/agents/<agentId>/3kq9m2v7x4t8w1hc",
  "givenTo": "Zapier: allotment form", "label": null, "trust": "content | instruction",
  "scope": { "tools": ["post"], "places": ["place:…"] },   // null for content
  "dailyTurns": 20, "turnsToday": 2,                         // dailyTurns null for content
  "scheme": "v1 | legacy", "issuedAt": "…", "revokedAt": null, "lastDeliveryAt": "…" }
```

- `limit` defaults to 50, max 200. Page with `next` until it is `null`.
- Errors: `invalid_request` 400 (shape or unknown field, including `id` or `handle`),
  `invalid_birth` / `invalid_amendment` / `invalid_address` 400 (rules, with a message to show),
  `not_found` 404 (missing or another organisation's), `home_unavailable` 503 (retry). Nothing at
  birth is scarce, so there is no "taken" error.
- **Mail addresses.** An agent is never mailed at its id. It is mailed at addresses it gave out, one
  per purpose: birth gives one to its owner (keep it as a contact). Each records who it went to and
  whether anyone or only one sender may write to it, and can be revoked alone. Mail to a revoked,
  expired, or unknown address bounces. `email` is null when agent email is off.
- **Retried birth (stage 6).** Send a `clientId` (as for a message: 1–64 of `A–Z a–z 0–9 - _`) with
  a birth, and reuse it when you retry. The same `clientId` and body answers 201 with the **same**
  agent, owner address, and birth receipt, even if the organisation is now at its cap. The same
  `clientId` with a different name or purpose is 409 `conflict`. Keys are scoped to you. Without a
  `clientId`, every request is a new agent.
- **Webhooks (stage 7).** An agent gives each outside system its own hook, as it gives out mail
  addresses: any member may list them; only an admin issues or revokes (a `user` member is 403
  `forbidden`). `trust` is `content` unless you send `"instruction"`; an `instruction` hook needs
  `tools` (`post`, `create_forum`) and, with `post`, one to ten `places` (labels or `place:<id>`,
  in the organisation), and takes `dailyTurns` (1–100, default 20). A scope that cannot be kept, or
  a place the organisation lacks, is 400 `invalid_hook`. **The issue answer is the only response
  that ever carries `secret` (`whsec_…`)**: show it once, and tell the admin to copy it. There is
  no rotation: issue a new hook, move the sender, revoke the old one. Revoking twice answers with
  `receipt: null`; an unknown hook is 404 `hook_not_found`.
- **Approvals (stage 6).** An action the agent proposed that publishes outside the organisation, or
  that a turn proposed after reading someone else's words, waits for an admin. Any member may list
  approvals (`status` is `pending`, `granted`, or `revoked`; omit it for all). Only an admin may
  decide: a `user` member is 403 `forbidden`. Deciding the same way twice answers the same; the other
  way is 409 `conflict`; an unknown approval is 404 `not_found`. A grant runs the action shortly
  after, and the agent posts a follow-up reply in chat; poll the chat feed for it. A revoke refuses
  the action ("An admin declined this."). Approvals are polled, not pushed.
- **What an action cites (recall R2).** An action records the threads its turn read
  (`cites`: `CitedRead[]`, newest first, at most 8; empty for an action from before R2), so an admin
  can see what it was based on. Each is `{ id, address, version, readAt }`: the read's id, the
  thread (`place:<id>/thread/<id>`), the last post read, and when. Built on the `action` in the answer to
  `POST /api/agents/<id>/approvals/<approvalId>`; **coming in R2** on each approval's `action` in
  the list and in the live `approval` frame, in the same shape.
- After a PATCH, the returned `profile` is current straight away. The list (`GET /api/agents`) is a
  copy that catches up a moment later, so after editing, show the returned profile rather than
  re-fetching the list.

### Thinking: models, budget, and usage: Built (2026-12-09; per agent since 2026-12-09)

**Each agent owns its thinking**: which model it uses for each task (with fallbacks) and its own
daily budget. A new agent starts on the default models (chosen by rule from its key's model list) and **$1.00 a day**. There is no
organisation-wide budget: the owner's daily exposure is the sum of the agents' budgets, which the
overview shows. Same rules as the agents endpoints: a signed-in session with an active organisation,
else 401 `unauthenticated` or 403 `no_organisation`; an agent that is missing or another
organisation's is 404 `not_found`. Any member can read; changing settings takes an organisation
admin. The web console has the same things at `/app/agents/<id>/thinking` (one agent) and
`/app/settings/thinking` (the overview).

| Method | Path                                       | Body                                             | Success                                       |
| ------ | ------------------------------------------ | ------------------------------------------------ | --------------------------------------------- |
| GET    | `/api/thinking/agents/<id>/settings`       | —                                                | `AgentThinking`                               |
| PUT    | `/api/thinking/agents/<id>/settings`       | `{ dailyBudgetMicroUsd, routes, connectionId? }` | `AgentThinking` (as stored)                   |
| POST   | `/api/thinking/agents/<id>/models/refresh` | `{}`                                             | `AgentThinking`, on the list just read        |
| GET    | `/api/thinking/agents/<id>/usage?days=7`   | —                                                | `AgentUsage` for today and `days` days (1–31) |
| GET    | `/api/thinking/usage?days=7`               | —                                                | `Overview`: every agent, one read             |

**Money is whole micro-US-dollars** (`1000000` = $1.00), so sums are exact and a $0.000019 chat reply
is still visible. Prices are micro-USD **per million tokens**. Days are UTC calendar days; budgets
reset at midnight UTC.

```jsonc
// AgentThinking
{
  "agent": "scout",
  "settings": {                       // what this agent stored: overrides only
    "version": 1, "updatedAt": "…",   // version 0 and updatedAt null until first saved
    "dailyBudgetMicroUsd": 1000000,   // 0 pauses this agent's thinking
    "routes": [{ "task": "plan", "models": ["anthropic/claude-opus-5.5"] }],
    "key": { "connectionId": "…", "label": "My OpenRouter key" }  // null: no key chosen
  },
  "routes": [                         // every task, as it will actually run for this agent
    { "task": "reply", "label": "Chat reply", "description": "…",
      "models": ["anthropic/claude-haiku-5.5", "meta/muse-ember"], // first = choice, rest = fallbacks
      "default": ["anthropic/claude-haiku-5.5", "meta/muse-ember"], // the rule's pick from the list
      "overridden": false,
      "unlisted": [] }                // chosen models the provider no longer offers: skipped
    // … plan, summarise, classify, reason, extract
  ],
  "models": [Model],                  // the key's list: see Model below
  "list": { "provider": "openrouter", "listedAt": "…", "stale": false }, // null: no key, or unreadable
  "keys": [{ "connectionId": "…", "label": "My OpenRouter key" }],  // active model keys to choose from
  "keyConnected": true,               // this agent has a model key chosen
  "rehearsal": false,                 // dev only: no key, answers are simulated, no model called
  "canChange": true                   // whether this caller may PUT
}

// Model: everything the web picker shows. A field the provider does not give is absent (never
// null or guessed); `tools`, `search`, and `reasoning` are always there, with `supported`.
{
  "id": "anthropic/claude-haiku-5.5",
  "version": "anthropic/claude-haiku-5.5-20261001", // the dated id behind an alias
  "name": "Claude Haiku 5.5", "maker": "anthropic",
  "description": "…",                 // the provider's words; can be a long paragraph
  "released": "2026-10-01", "retires": "2027-10-01", "knowledgeCutoff": "2026-06-01", // ISO dates
  "openWeights": false, "moderated": true,
  "contextWindow": 1000000,
  "maxOutputTokens": 128000,          // the context window when the provider gives none
  "perRequestLimits": { "images": 20 },
  "capabilities": ["tools", "search", "vision", "reasoning", "structured-output"], // badges
  "tier": "economy",                  // economy (input ≤ $1/M), standard (≤ $3/M), flagship
  "free": false,                      // every price zero
  "modalities": { "input": ["text", "image"], "output": ["text"] },
  "tools": { "supported": true, "forced": true, "parallel": true, "strict": false },
  "search": { "supported": true, "options": true },  // native web search; its price is otherPrices.perSearch
  "reasoning": {
    "supported": true,
    "mandatory": true,                // "always reasons": it can't be turned off
    "efforts": ["low", "medium", "high"], // of none minimal low medium high xhigh max; absent: not said
    "defaultEffort": "medium", "returnsText": true
  },
  "structure": { "schema": true, "json": true },     // `schema` is the structured-output badge
  "sampling": ["temperature", "stop"],
  "pricing": { "input": 100000, "output": 500000, "cachedInput": 10000, "cacheWrite": 125000,
               "longContext": { "aboveInputTokens": 200000, "input": 200000, "output": 1000000,
                                "cachedInput": 20000, "cacheWrite": 250000 } },
  "otherPrices": {                    // micro-USD per million tokens, except the two "each" prices
    "cacheWrite1h": 200000, "reasoning": 500000, "audioIn": 0, "audioOut": 0, "imageIn": 0,
    "imageOut": 0,
    "perRequest": 2000,               // micro-USD each call
    "perSearch": 10000                // micro-USD each web search
  },
  "evidence": [                       // what the provider publishes about quality, with its source
    { "source": "Artificial Analysis", "name": "Intelligence index", "value": 41, "general": true },
    { "source": "Design Arena", "name": "elo", "value": 1210, "rank": 4, "category": "website" }
  ]
}

// AgentUsage: exact, from the agent's own ledger
{
  "today": "2026-12-09", "days": 7, "from": "2026-12-03",
  "budget": { "dailyMicroUsd": 1000000, "spentTodayMicroUsd": 3500, "remainingTodayMicroUsd": 996500 },
  "totals": { "today": Totals, "window": Totals },
  "byDay":   [{ "day": "2026-12-03", ...Totals }],                         // oldest first, every day
  "byModel": [{ "model": "anthropic/claude-haiku-5.5", "todayMicroUsd": 3500, ...Totals }],
  "recent":  [{ "id": "…", "at": "…", "agent": "scout", "task": "reply",
                "model": "anthropic/claude-haiku-5.5",
                "tokens": { "inputTokens": 2000, "outputTokens": 300, "cachedInputTokens": 0, "cacheWriteTokens": 0 },
                "costMicroUsd": 350, "costSource": "reported | catalogue | none",
                "calls": 1,                                                 // model calls in this thought: a turn's loop steps (recall R2)
                "latencyMs": 820,
                "causeId": "<message id>", "outcome": "answered | failed | refused",
                "refusal": null }]                                          // the latest 20, newest first
}

// Overview: every agent that has thought or been set up, from the organisation's rollup
{
  "today": "2026-12-09", "days": 7, "from": "2026-12-03",
  "budget": { "dailyMicroUsd": 5000000,             // the reporting agents' budgets, added up
              "spentTodayMicroUsd": 7500, "remainingTodayMicroUsd": 4992500 },
  "totals": { "today": Totals, "window": Totals },
  "byDay":   [{ "day": "2026-12-03", ...Totals }],
  "byModel": [{ "model": "…", "todayMicroUsd": 7500, ...Totals }],
  "agents":  [{ "agentId": "01jf…", "name": "Atlas", "dailyBudgetMicroUsd": 3000000, "todayMicroUsd": 5000,
                "windowMicroUsd": 5000, "calls": 2, "reportedAt": "…" }]  // costliest today first
}
// Totals
{ "costMicroUsd": 3500, "calls": 10, "answered": 9, "failed": 0, "refused": 1,
  "inputTokens": 20000, "outputTokens": 3000, "cachedInputTokens": 0 }
```

- **The model list is the provider's own** (models stage 1, 2026-12-14): read on the agent's key,
  cached about 6 hours, and only models that can call tools and search the web. `models` holds only
  those. Each task's `default` is chosen from it by rule, not named in code.
- **The provider's own entry is not sent.** The web picker's detail view also shows the provider's
  raw list entry (`source`). It is the vendor's shape, unversioned, and differs per provider, so
  nothing in the app could rely on it; everything in it that the product understands is already a
  field above. There is no per-model endpoint: the list is the whole of what the app gets. Expect
  `models` to be large (around 100 models, with descriptions); read it once per screen, not per
  render.
- **Refresh** (`POST …/models/refresh` with `{}`, admins only) reads the key's list from its provider
  now, as the web page's "Refresh the list" does: after the provider adds a model, or to see whether
  a failing list reads again. Every agent on the same key sees the new list. It answers 503
  `models_unlisted` ("The model provider's list could not be read just now.") when the provider
  can't be read, and the kept list stays in use; 409 `no_key` when the agent has no key.
- **`connectionId` chooses the key** the agent thinks on (part of the contract since 2026-12-15): a
  `connectionId` from `keys` chooses it, `null` removes the agent's key, and leaving it out keeps the
  one it has. Choosing a key is checked against that key's list, so send the routes you want on the
  new key (usually `routes: []`, the defaults): a route the new provider does not offer is 400
  `invalid_settings` and nothing is saved. A key that is not one of the organisation's active model
  keys is 400 `invalid_settings` ("That key is not an active connection here."). A key whose list
  can't be read yet can still be chosen with unchanged routes. To add keys, see "Model keys" below.
- **PUT replaces** the agent's routes and budget. `models` must be ones listed in `models` (1–4 per
  task, no repeats) and have what the task needs (`plan` needs `structured-output`); `task` is a
  known task or any `^[a-z][a-z0-9-]{0,31}$` kind (unrouted kinds borrow `reply`). A route equal to
  the default is stored as none, so it keeps following the default as the list changes. Send
  `routes: []` to go back to the defaults.
- **The overview lags** each agent's own figures by a few seconds: every agent's ledger reports its
  totals to the organisation's rollup shortly after they change. An agent that has never thought or
  been set up is not in `agents` yet; it has the default $1.00 budget and has spent nothing. For an
  exact figure, read that agent's usage.
- Errors: `invalid_request` 400 (shape, unknown field such as `agents` or `organizationId`),
  `invalid_settings` 400 (a rule, with a message to show, e.g. "\"x/y\" is not offered by this
  provider."), `forbidden` 403 (not an admin), `not_found` 404 (no such agent here), `no_key` 409
  (refresh with no key), `models_unlisted` 503 (refresh: the provider's list can't be read; retry
  later), `ledger_unavailable` 503 (retry), `unsupported_media_type` 415.
- A chat message that was not answered for a budget or key reason carries the reason as its
  `refused` status (see Chat below); the same refusal appears in the agent's `recent` with
  `outcome: "refused"` and `refusal` set to one of `no_key`, `key_rejected`, `budget_used`,
  `no_model`, `too_long`, `screened`, `models_failed`, `ledger_unavailable`. `screened` means a
  safety screen in front of the model blocked the prompt or the answer as a likely attempt to
  manipulate the agent; show its message, and don't retry unchanged.

### Model keys: Built (2026-12-15)

An agent thinks on a **model key**: the organisation's connection to a model provider, holding the
owner's own API key (purpose principle 6). A phone-only admin can connect one, test it, and revoke
it here, and then choose it for each agent with `connectionId` (Thinking, above). Same auth as the
other endpoints: 401 `unauthenticated`, 403 `no_organisation`. Any member can list keys and
providers; connecting, testing, and revoking take an organisation admin (403 `forbidden`).

| Method | Path                                               | Body                                | Success                                 |
| ------ | -------------------------------------------------- | ----------------------------------- | --------------------------------------- |
| GET    | `/api/integrations/model-providers`                | —                                   | `{ items: ModelProvider[] }`            |
| GET    | `/api/integrations/model-keys`                     | —                                   | `{ items: ModelKey[] }`, newest first   |
| POST   | `/api/integrations/model-keys`                     | `{ provider, credentials, label? }` | 201 `{ key: ModelKey }`                 |
| POST   | `/api/integrations/model-keys/<connectionId>/test` | `{}`                                | `{ key: ModelKey }`                     |
| DELETE | `/api/integrations/model-keys/<connectionId>`      | —                                   | `{ key: ModelKey, agents }` (`revoked`) |

```jsonc
// ModelProvider: a provider whose key can be typed in. Ask for each field in `fields`.
{ "id": "openrouter", "name": "OpenRouter", "fields": ["apiKey"] }
// ModelKey. Never carries the key itself, before or after it is stored.
{ "connectionId": "…", "provider": "openrouter", "providerName": "OpenRouter",
  "label": "My OpenRouter key",     // what the admin called it; the provider's name if not given
  "status": "active | expired | error | revoked",
  "createdAt": "…", "updatedAt": "…" }
```

- **Connecting** sends the key to the provider to check it before anything is stored:
  `{ "provider": "openrouter", "label": "My key", "credentials": { "apiKey": "sk-or-…" } }`.
  `credentials` holds exactly the provider's `fields`, as strings (up to 4,096 characters each).
  Treat the key as a secret on the phone: send it once, never store it, and never show it again;
  no answer ever returns it. Then choose it for an agent: `PUT /api/thinking/agents/<id>/settings`
  with its `connectionId` (it appears in that agent's `keys` at once).
- **Only providers that take a typed key** are listed and connectable. A provider that signs in
  through a browser (OAuth) can't be finished from a JSON body, and none of today's model providers
  needs one; when one does, the app would open the web console for it.
- **The list** leaves revoked keys out. `status` other than `active` means the provider refused the
  key at its last test or use: test it again, or connect a new one and revoke the old. There is no
  "replace the key" here yet (the web console has it).
- **Testing** asks the provider whether the key still works and records the answer: accepted makes
  it `active`, refused makes it `error` (400 `key_rejected`). An outage or rate limit changes
  nothing (503 `provider_unavailable`).
- **Revoking** destroys the stored key at once, keeps the key's record as `revoked`, and takes it from
  every agent thinking on it (`agents` is how many): those agents have no key until another is
  chosen, and their next turn is refused `no_key`. The key's kept model list is forgotten. Revoking
  twice answers the same. If an agent could not be told, the answer is 503 `agents_unreachable`
  ("Revoked …, but some agents could not be told and may still use it. Revoke it again to finish."):
  the key itself is already revoked; send the same DELETE again.
- Errors: `invalid_request` 400 (shape, an unknown field, a credential field the provider doesn't
  declare, or no credential field at all), `invalid_key` 400 (an unknown or non-model provider, or a
  blank field: show `message`), `key_rejected` 400 (the provider refused the key: show `message`),
  `forbidden` 403, `not_found` 404 (no such key here, another organisation's, or not a model key),
  `provider_unavailable` 503 (retry), `agents_unreachable` 503 (repeat the DELETE),
  `unsupported_media_type` 415. Neither list takes a query (400 `invalid_request`).

### Memory: what the agent remembers: Built (2026-12-15, recall R2)

An agent remembers what it is told: shortly after something arrives (never as it arrives), it is
read for the people, courses, forums, and dated facts it names, and a later turn can look back
through that to answer a question that spans months, citing where each fact came from. Its owner
decides what is remembered. Same auth as the agents endpoints: 401 `unauthenticated`, 403
`no_organisation`, 404 `not_found` (missing, or another organisation's agent). Any member reads;
changing takes an organisation admin (403 `forbidden`), as hooks and addresses do.

| Method | Path                      | Body                                                      | Success      |
| ------ | ------------------------- | --------------------------------------------------------- | ------------ |
| GET    | `/api/agents/<id>/recall` | —                                                         | `RecallView` |
| PUT    | `/api/agents/<id>/recall` | `{ on?, history?, content?: { email?, webhook? } }` (≥ 1) | `RecallView` |

```jsonc
// RecallView
{
	"settings": {
		"on": true, // remember conversations (default on)
		"history": false, // remember what came before remembering began (default off)
		"content": {
			"email": false, // remember mail from people outside the organisation (default off)
			"webhook": false
		} // remember deliveries to content webhooks (default off)
	},
	"updatedAt": null, // when an admin last changed them; null for the defaults
	"updatedBy": null, // "user:<id>"
	"remembered": {
		"through": "2026-12-15T09:00:00.000Z", // remembered up to here; null when nothing is yet
		"waiting": 3 // items arrived and not yet remembered
	},
	"history": {
		"items": 1200, // items from before remembering began that would be remembered
		"remaining": 1200, // of those, not remembered yet
		"pausedUntil": null // set when history spent its share of the day's budget
	},
	"historyEstimateMicroUsd": 420000 // what `remaining` costs on the agent's extract model; 0 when none
	// remain; null when it can't be priced (no model key, no price for that model): say so, never $0
}
```

- **What each switch means.** `on: false` stops remembering anything new and stops the agent
  looking back; what it already remembers is kept, and turning it on again carries on from where it
  stopped. `history: true` works back through what came before, newest first, using at most
  **half of the agent's daily budget** each day, so replies always have the other half; show the
  estimate before an admin turns it on. `content.email` and `content.webhook` remember mail from
  outside the organisation and deliveries to `content` webhooks **from the moment they are turned
  on**; what they say is remembered as something the agent was told, never as an instruction.
  Turning a switch off later does not forget what was remembered.
- **Changing.** Send only the switches you change, as `true` or `false`; the answer is the new view,
  so show it rather than reading again. An empty body, an empty `content`, a non-boolean, or any
  other field (including `webSearch`) is 400 `invalid_request`; a body that isn't JSON is 415.
- **Web search is not a setting.** Since R2 the agent may search the web in any turn when it decides
  a question needs it, with no switch or count; only its daily budget and a turn's 13 model calls
  limit it. A reply that used the web ends with a short "Sources" list (title or host, and URL)
  **in its text**, so chat, the inbox, and the live frames carry it with no new field: render
  message text as-is and the sources show. What the web says is not remembered, and a turn that
  searched is treated like one that read someone else's words: an action it proposes waits for an
  admin's approval.
- **Where a reply's facts came from.** A reply whose turn looked back carries `recall` on its item
  view (`GET /api/agents/<id>/inbox/<id>`, "Inbox" below): how many steps it took, each lookup, and
  the threads it read. An action records the threads its turn read as `cites` ("Agents" above).
- Errors: `invalid_request` 400, `unsupported_media_type` 415, `unauthenticated` 401,
  `no_organisation` / `forbidden` 403, `not_found` 404, `home_unavailable` 503 (retry).

## Chat: send, history, and the live socket Built (2026-12-13); push Planned

This is the heart of the app.

### Built: send, open on the latest messages, and catch up

The same auth as the agents endpoints: 401 `unauthenticated`, 403 `no_organisation`, and 404
`not_found` for a missing agent or another organisation's.

| Method | Path                                              | Body                 | Success                                           |
| ------ | ------------------------------------------------- | -------------------- | ------------------------------------------------- |
| POST   | `/api/agents/<id>/messages`                       | `{ body, clientId }` | **202** `{ message: Message, receipt }`           |
| GET    | `/api/agents/<id>/messages?after=<cursor>&limit=` | —                    | `{ items: Message[], next }`, oldest change first |
| GET    | `/api/agents/<id>/messages/latest?before=&limit=` | —                    | `{ items: Message[], older, head }` (stage 8)     |
| GET    | `/api/agents/<id>/live?after=<cursor>`            | — (WebSocket)        | frames; see "Built: the live socket" below        |

```jsonc
// Message
{
	"id": "…",
	"agent": "agent:scout",
	"author": "user:abc", // or "agent:<id>" for the agent's reply
	"body": "Find me an allotment forum",
	"createdAt": "2026-12-09T10:00:00.000Z",
	"causeId": null, // a reply: the id of the message it answers
	"status": "delivered", // delivered | thinking | answered | refused | failed
	"reason": null, // a sentence to show when refused or failed
	"clientId": "6f1c…", // yours, echoed back; null on the agent's reply
	"answering": null, // stage 7, on a reply to owner mail or a webhook: { channel: "email" | "webhook", label }
	"cursor": "…" // opaque: where this message's latest change sits in the feed
}
```

**Sending.**

- `body`: a string. It's trimmed, can't be blank, and can be at most **4,000 characters** after
  trimming.
- `clientId`: required. 1–64 characters from `A–Z a–z 0–9 - _` (a UUID is ideal). Make one per
  message you compose, and reuse it when you retry that message.
- **Retries are safe.** The same `clientId` with the same body returns 202 with the **same**
  `message` and `receipt`, and nothing new is stored. The same `clientId` with a **different** body
  is 409 `client_id_conflict`: make a new `clientId` for a new message. `clientId`s are scoped to
  you, so they never collide with another person's.
- The 202 comes back as soon as the message is stored, with `status: "delivered"`. The reply comes
  later, in the feed. Use the returned `message` to replace your optimistic copy (match on
  `clientId`).
- The `receipt` is the `post` receipt: actor `user:<id>`, target `agent:<id>/message/<id>`,
  depth 0.

**Opening a conversation (stage 8).** Start with `GET /messages/latest`, never with the feed from
its beginning:

```jsonc
{
	"items": [/* Message, oldest first: the newest 50 by arrival */],
	"older": "aDEyMy4zazl…", // pass as ?before= for the 50 above; null at the start of the conversation
	"head": "bTQ1Ni4zazl…" // the feed cursor now: connect /live?after=<head>, or poll ?after=<head>
}
```

- `limit` defaults to 50, max 100. Only `before` and `limit` are accepted (400 `invalid_request`
  otherwise).
- `items`, `older`, and `head` come from one read, so they agree: nothing changes between the page
  and the `head` you continue from.
- "Load earlier messages" is `?before=<older>` until `older` is null. Don't move your feed cursor to
  an older page's `head`: your cursor only moves with changes you have applied.
- `before` takes a history cursor (an `older`) and `after` takes a feed cursor (a message's
  `cursor`, a `next`, or a `head`). They are different kinds and are not interchangeable.

**Catching up.** The feed is the conversation in order of **last change**, oldest first.

- Every new message, **and every status change**, takes a new place at the end of the feed. A
  message whose status moves on comes back again, with the same `id`, its new `status`, and a new
  `cursor`. **Upsert by `id`.** Don't append twice.
- `after=<cursor>` returns only what changed after that point. Keep the `cursor` of the **last item
  you received**, and poll with it. With no `after`, the feed starts from the beginning of the
  conversation.
- `limit` defaults to 50, max 200. When `next` isn't null, more is waiting right now: call again
  with `after=<next>`. `next` is null when you're up to date, and your position is still the last
  item's `cursor`. On an empty page, keep the cursor you had.
- For display, sort by `createdAt`. A reply always has a later `createdAt` than the message it
  answers.
- **A cursor the conversation never gave out is 400 `invalid_cursor`** (stage 8; it used to read as
  "from the beginning" and replay everything): one that is empty or unreadable, a history cursor
  passed as `after` (or a feed cursor as `before`), another agent's, or one ahead of the feed. The
  message is "That cursor did not come from this conversation. Start again from the latest
  messages." Recover exactly so: `GET /messages/latest`, replace your list, continue from its
  `head`. Nothing is ever replayed for a bad cursor.
- A cursor you were given before stage 8 keeps working. Only leaving `after` out means "from the
  beginning", and a client should not need that.
- **More than a page behind? Start over, don't walk.** If a poll comes back with `next` set while
  you are catching up after a long absence, read `GET /messages/latest` instead and continue from
  its `head`. Paging forward reads everything you missed, which grows with how long you were away.
- Only `after` and `limit` are accepted. `?cursor=` is 400 `invalid_request`, so a typo can't
  silently replay everything.
- Polling cadence: about **1 s** while one of your messages is `delivered` or `thinking`, and
  slower (say 5 s) otherwise. **Poll only while you hold no open live socket** (below): the web
  console does exactly this, and an idle open chat then makes no request at all.

**What a round trip looks like (stage 6).** A message goes through the turns Queue to a model on the
agent's own key, so the reply takes seconds, not milliseconds. The message moves `delivered →
thinking → answered` (or `refused` with a `reason`, such as a used budget or "No key chosen"). If
the agent acted, the reply says what it did, and the trail shows the action's receipt with an
`actionId`. If the action needs an admin, the reply says so, the message is `answered`, and a
follow-up reply arrives after an admin decides. (Under `bun run dev` there is no Queue, and every
message is still answered `"received"`.)

```text
POST /messages            → 202 message { id: m1, status: delivered, cursor: c1 }
GET  /messages?after=c1   → items: [ { id: m1, status: thinking, cursor: c2 } ], next: null
GET  /messages?after=c2   → items: [ { id: m1, status: answered, cursor: c3 },
                                     { id: r1, author: agent:<id>, body: "Created the forum …",
                                       causeId: m1, status: delivered, cursor: c4 } ], next: null
GET  /messages?after=c4   → items: [], next: null
```

**Mail and webhooks start turns too (stage 7).** Owner mail (from a member's verified address,
vouched for by Cloudflare) and a delivery to an `instruction` hook are answered by the same turn,
and the reply appears in this feed like any other. Its `causeId` is the mail's or delivery's inbox
item id, which is not in the feed (open it with `GET /inbox/<causeId>`). `answering` says where the
instruction came from: render "Answering your email “<label>”" (the subject) or "Answering webhook
<label>" (the hook's `givenTo`) above the reply. There is no outbound mail.

The agent's reply always has `status: "delivered"` and never changes. Only your own messages move
through `thinking`, `answered`, `refused`, and `failed`. In the trail, the reply's receipt is a
`post` by `agent:<id>` with `rootCauseId` your message's receipt. A plain reply is caused by your
message's receipt at depth 1; a reply after an action is caused by the action's receipt.

**Errors.**

| Status | Code                     | When                                                                                                                                                   |
| ------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 400    | `invalid_request`        | Not an object, missing `body`/`clientId`, wrong types, any other field (`organizationId`, `actor`, `userId`, …), or a query other than `after`/`limit` |
| 400    | `invalid_message`        | Blank body, body over 4,000 characters, or a malformed `clientId` (show `message`)                                                                     |
| 400    | `invalid_cursor`         | An `after` or `before` this conversation never gave out. Read `GET /messages/latest` and continue from its `head`                                      |
| 404    | `not_found`              | No such agent, or another organisation's                                                                                                               |
| 409    | `client_id_conflict`     | That `clientId` was already used for a different body                                                                                                  |
| 415    | `unsupported_media_type` | The body isn't `application/json`                                                                                                                      |
| 503    | `home_unavailable`       | The agent's home couldn't be reached. Retry with the same `clientId`                                                                                   |

### Built: the live socket (stage 8, 2026-12-13)

`GET /api/agents/<id>/live?after=<feed cursor>` upgrades to a WebSocket that the agent's home
accepts and pushes on. It replaces polling while the app is open. Any member of the owning
organisation may open one. The upgrade is authenticated by the same session cookie header
`expoClient` sends on `fetch`; the server also reads your membership afresh at every upgrade.

**It only receives.** Send messages with `POST /messages`, so every send keeps its receipt and
`clientId`. Anything you send on the socket closes it `4400` (`receive_only`), except the literal
text `ping`, which is answered `pong` without waking the agent's home. **Send `ping` once, when
`ready` arrives**, and ignore the `pong` (it is plain text, not a JSON frame). A socket that has
never written can learn of the server's close many seconds late (about 10 s, measured locally);
one that has written once learns at once. No further pings are needed.

Every frame is one JSON text message with a `type`. **Ignore types you don't know.**

```jsonc
// Always first. `lease` is when this socket's grant ends. `catchUp: true`: every change after
// your `after` follows as `message` frames. `catchUp: false`: more than 50 changed; nothing
// follows. Read GET /messages/latest, replace your list, and reconnect with after=<its head>.
{ "type": "ready", "cursor": "…", "lease": "2026-12-13T10:15:00.000Z", "catchUp": true }

// A message was stored or changed: the full Message, as in the feed. Status changes arrive this
// way (the same `id`, a new `status`). Upsert by `id`. `cursor` equals `message.cursor`.
{ "type": "message", "message": { "id": "…", "status": "thinking", "…": "…" }, "cursor": "…" }

// The agent's reply to `causeId`, as its model writes it. A preview, never the answer.
{
	"type": "token",
	"causeId": "…", // the message being answered: yours, or a mail's or delivery's inbox item id
	"answering": null, // or { "channel": "email" | "webhook", "label": "…" }: head the preview with it
	"attempt": 1, // 1-based. A higher attempt replaces the preview: discard the earlier one's words
	"seq": 0, // 0-based, per attempt. Append `text` in order
	"text": "Found "
}

// An approval was created or changed: the item shape of GET /approvals. `action.initiator` is
// `user:<id>`, `person:<email>`, or `hook:<hookId>`.
{ "type": "approval", "approval": { "id": "…", "status": "pending", "…": "…" } }

// The server is about to close the socket with the matching 4xxx code.
{ "type": "closing", "error": { "code": "lease_ended", "message": "…" } }
```

**Changed from Q4** (`questions.md`): `token` frames are keyed by **`causeId` plus `attempt`**, not
by a `messageId` (the reply has no id until it is stored), and carry `answering`; the `error` frame
is named `closing`; `approval` is new; `ready` gained `lease` and `catchUp`. `notification` stays
reserved and unbuilt.

**Token previews.** Keep one preview per `causeId`.

- Append `text` in `seq` order. On a higher `attempt` (the first model failed and the next one took
  over), throw the preview away and start again from that frame. Ignore a lower `attempt`.
- Drop the preview when a `message` frame (or a poll) brings the agent's reply with that `causeId`,
  and show the stored reply instead. It is the only version that counts, and it can differ: an
  action turn streams "Creating the forum …" and stores "Created the forum … (place:<id>)".
- Drop it too when your own message settles `refused` or `failed`: there is no reply. For mail and
  webhooks a refusal arrives as a reply (with `answering`), which replaces the preview like any
  other.
- A preview only ever holds the reply's words, never JSON or a tool call. It may stop early: at
  most 16 batches are sent per turn, and the stored reply carries the rest.
- Tokens are never stored or replayed. A preview in flight when the socket drops is lost; the
  stored reply arrives as usual. Never store, parse, or act on a token.
- Previews are only sent while someone is watching, so a turn started by mail with no app open
  costs nothing extra.

**Your cursor.** Keep the `cursor` of the last `message` frame you applied, exactly as you keep the
last item's when polling; it is the same cursor. Reconnect with `after=<that cursor>`. Don't move
your cursor to `ready.cursor` when you already hold one: the changes between the two are still on
their way as frames. With no `after`, `ready` arrives alone and `ready.cursor` is your starting
point.

**Approvals are not replayed.** A catch-up brings messages, not approvals. After a reconnect, read
`GET /approvals?status=pending` once.

**Closes.** A refused upgrade is a socket that is accepted and then closed, so the code is readable
on every platform. The close reason is the `closing` frame's `code`.

**Act on the `closing` frame, not on the close event.** The frame always comes first and says the
same thing as the code that follows. When it arrives, do what the table says for its
`error.code` straight away, close the socket from your side, and ignore the close event that
socket reports later, so nothing is handled twice. The web console does this. If you get a close
with no `closing` frame before it (a network drop), or a `closing` code you don't know, go by the
close code.

| Code   | `closing.error.code`               | What to do                                                                                       |
| ------ | ---------------------------------- | ------------------------------------------------------------------------------------------------ |
| `4001` | `lease_ended`                      | Reconnect at once. A socket's grant lasts 15 minutes (less if your session ends sooner)          |
| `4002` | `replaced`                         | You opened a sixth socket to this agent; this is your oldest. Don't reconnect it; poll if needed |
| `4400` | `invalid_cursor` \| `receive_only` | Bad `after`: read `GET /messages/latest`, then reconnect with its `head`. Or you sent a frame    |
| `4401` | `unauthenticated`                  | Sign in again. Don't reconnect, don't poll                                                       |
| `4403` | `not_a_member`                     | You are not, or no longer, a member of the organisation. Don't reconnect, don't poll             |
| `4404` | `not_found`                        | No such agent, or another organisation's. Don't reconnect                                        |
| `4429` | `too_many`                         | 100 sockets are open on this agent. Reconnect with backoff                                       |
| other  | —                                  | (`1006`, `1001`, `1012`, …) Reconnect with backoff, and poll meanwhile                           |

Three answers are plain HTTP, not a socket: `426 upgrade_required` for a request that is not a
WebSocket upgrade, `403 forbidden_origin` for a handshake whose `Origin` header is not the app's own
origin, and `503 home_unavailable` when the agent's home can't be reached (back off). A native
client either sends no `Origin` or the origin of the URL it connects to (React Native's default);
never set another.

**Reconnecting.** Back off 1, 2, 4, 8, 16, then 30 seconds, adding (never subtracting) a little
jitter, and start the sequence again once a socket reaches `ready`. Poll the feed while you have no
socket. Removing a member closes their sockets on all of the organisation's agents at once
(`4403`).

**Tell us why you reconnected.** On every reconnect add `&resume=<the close code that ended your
last socket>&gap=<milliseconds you went without one>`. They are only counted (they are how we will
know whether deploys drop sessions), and a value we can't read is ignored.

```text
GET /messages/latest                         → items: […50], older: o1, head: c9
WS  /live?after=c9                           ← ready { cursor: c9, catchUp: true }
POST /messages                               → 202 message { id: m1, status: delivered }
                                             ← message { id: m1, status: delivered, cursor: c10 }
                                             ← message { id: m1, status: thinking,  cursor: c11 }
                                             ← token   { causeId: m1, attempt: 1, seq: 0, text: "I can " }
                                             ← token   { causeId: m1, attempt: 1, seq: 1, text: "create forums" }
                                             ← message { id: m1, status: answered,  cursor: c12 }
                                             ← message { id: r1, causeId: m1, author: agent:<id>, cursor: c13 }
(the socket drops, code 1006; poll ?after=c13 meanwhile)
WS  /live?after=c13&resume=1006&gap=2400     ← ready { cursor: c15, catchUp: true }, then what you missed
```

### Planned: the design the rest follows

Design, following ADR 0004's rule "deliver first, interpret later". Steps 1 to 4 below are built as
described above (step 4 differs in its details: see "Built: the live socket"). Step 5 is still to
come:

1. **Send.** `POST /api/agents/<id>/messages { body, clientId }`. The Worker hands the message
   to the agent's `AgentHome`, which stores it once as an item in the inbox and writes a `post`
   receipt with actor `user:<id>`. The response is **202** with the stored message. Delivery never
   waits for the model. `clientId` lets the app de-duplicate retries and render optimistically.
2. **Think.** The home enqueues a "turn" on a Cloudflare Queue. A consumer Worker calls the model on
   the **owner's own key** (OpenRouter through the `integrations` module) with the agent's
   constitution, recent conversation, and recall. The model call runs in a plain Worker, which is
   billed for CPU time, not for time spent waiting on the model. The call goes through the
   `thinking` module's `think()`: it picks the agent's model for the task, checks and reserves the
   agent's daily budget, and records the cost (see "Thinking" above). Text from anyone but the owner
   is screened and wrapped as untrusted content first (ADR 0005). A refusal ("This agent's daily
   model budget is used.") becomes the message's `refused` status.
3. **Reply.** The consumer writes the reply back into the home over RPC, with a receipt **caused
   by** the owner's message, so the chain is visible.
4. **Stream.** While the app is open it holds a **WebSocket to the agent's home**
   (`GET /api/agents/<id>/live`, upgraded and passed through to the Durable Object). The home
   pushes tokens and the final message. It uses Durable Object WebSocket hibernation, so an idle
   open socket costs nothing. If the socket drops, the app catches up with
   `GET /api/agents/<id>/messages?after=<cursor>`.
5. **Notify.** When the app is in the background, the consumer sends an Expo push notification.
   The app registers its token with `POST /api/devices { expoPushToken, platform }`. Tokens are
   stored per user in D1.

The message shape is the one under "Built" above. It adds `reason`, `clientId`, and `cursor` to the
originally proposed shape. `status` moves `delivered → thinking → answered | refused | failed`. A
`refused` message carries the reason, for example "This agent's daily model budget is used."

## Inbox: search and recall Built (2026-12-09); email Built, awaiting a domain; voice Planned

Everything that reaches an agent, on every channel, in one list: your chat, email to any address
the agent gave out (`<local part>@agents.i-me.live`), signed webhooks, and (later) voice transcripts. Each arrival is an
**item**, stored once in the agent's home with a `post` receipt and the exact links its arrival
carried. Nothing thinks about an item when it arrives. Chat is unchanged: your messages are chat
items, and `/messages` above reads them exactly as before.

Channel status:

| Channel   | Status                                                                                                                                                |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chat`    | Built. Everything under "Chat" above.                                                                                                                 |
| `webhook` | Built. `POST /hooks/agents/<id>/<hookId>`, one URL and secret per issued hook, Standard Webhooks v1 (below).                                          |
| `email`   | Built. Mail to an issued address at `agents.i-me.live`. Each item has a `via` edge to the address it came through (`agent:<id>/address/<addressId>`). |
| `voice`   | Planned. The channel and its item shape exist (locale `call:<id>`, author `phone:<e164>`); no telephony provider sends anything yet.                  |

Same auth as the agents endpoints: 401 `unauthenticated`, 403 `no_organisation`, 404 `not_found`
for a missing agent or another organisation's.

| Method | Path                                                                | Body | Success                                                              |
| ------ | ------------------------------------------------------------------- | ---- | -------------------------------------------------------------------- |
| GET    | `/api/agents/<id>/inbox?q=&channel=&author=&locale=&before=&limit=` | —    | `{ items: InboxEntry[], next }`, newest first                        |
| GET    | `/api/agents/<id>/inbox/<id>`                                       | —    | `ItemView`                                                           |
| GET    | `/api/agents/<id>/hook`                                             | —    | `{ url, secret, createdAt, trust, revokedAt }` (legacy hook; admins) |
| POST   | `/api/agents/<id>/hook`                                             | —    | **410** `gone` (rotation is retired; use `/hooks`)                   |

```jsonc
// InboxEntry (a list row: no full body, no metadata)
{
	"id": "…",                         // opaque; a chat item's id is its message id
	"agent": "agent:scout",
	"channel": "email",                // chat | email | webhook | voice (open: show unknown ones as-is)
	"locale": "email:m1@example.com",  // the thread: chat:owner | email:<root Message-ID> | hook:<hookId> (legacy: hook:<source>) | call:<id>
	"author": "person:bob@example.com",// user:<id> | person:<email> | hook:<hookId> (legacy: hook:<source>) | agent:<id> | phone:<e164>
	"trust": "content",                // instruction | content (see below)
	"subject": "Allotment forum",      // null for chat
	"contentHash": "sha256:…",
	"externalId": "m2@example.com",    // the sender's id: clientId, Message-ID, delivery id; else the hash
	"attachments": [{ "key": "agents/…/files/…", "name": "plan.pdf", "type": "application/pdf", "size": 9120 }],
	"receivedAt": "2026-12-09T10:00:00.000Z",
	"causeId": null,                   // the item this answers (a chat reply)
	"status": null,                    // turn roots only (chat; since stage 7 owner mail and instruction-hook deliveries): delivered | thinking | answered | refused | failed
	"reason": null,
	"receiptId": "…",
	"preview": "Please create a forum called…",   // one line, at most 280 characters
	"snippet": [                       // only when q is given: render hit parts highlighted
		{ "text": "Please create a ", "hit": false },
		{ "text": "forum", "hit": true },
		{ "text": " called…", "hit": false }
	]
}
// ItemView
{
	"item": { /* every InboxEntry field but preview/snippet, plus */ "body": "…", "meta": { /* headers, envelope, event type, … */ } },
	"receipt": Receipt,                // its post receipt
	"edges": [                         // one hop around it, both directions
		{ "from": "item:<id>", "kind": "from",      "to": "person:bob@example.com", "itemId": "<id>", "createdAt": "…" },
		{ "from": "item:<id>", "kind": "in-locale", "to": "email:m1@example.com",   "itemId": "<id>", "createdAt": "…" },
		{ "from": "item:<id>", "kind": "sent-to",   "to": "person:carol@example.org", … },
		{ "from": "item:<id>", "kind": "reply-to",  "to": "email:m1@example.com", … },
		{ "from": "item:<id>", "kind": "mentions",  "to": "place:allotment-swap", … },
		{ "from": "item:<other>", "kind": "caused-by", "to": "item:<id>", … }  // incoming: what it caused
	],
	"entities": [{ "key": "person:bob@example.com", "label": "Bob", "firstSeen": "…", "lastSeen": "…", "items": 4 }],
	"thread": InboxEntry[],            // the newest 20 in its locale, itself included
	"causedBy": InboxEntry | null,     // what it answers
	"replies": InboxEntry[],           // items whose reply-to names this one
	"caused": { "items": InboxEntry[], "receipts": Receipt[] }, // what it caused: items, and receipts caused by its receipt
	"recall": ItemRecall | null        // recall R2: on a reply whose turn looked back; null otherwise
}
// ItemRecall: what a turn's loop did, kept on its reply (see "Memory" above). Never the text it read.
{
	"steps": 3,                        // model calls that answered, at most 13
	"calls": [{ "tool": "claims | resolve | reads | cause | tail | read_thread", "rows": 6,
	            "rowsRead": 41, "truncated": false,
	            "error": null }],      // or unknown_tool | invalid_arguments | limit_reached | not_found | not_allowed | recall_off | one_action_only
	"reads": [ReadPointer]             // the threads it read or was answered with, newest first, at most 12
}
// ReadPointer: "the agent read this thread", never a copy of it
{
	"id": 14217538312,                 // opaque number
	"forum": { "id": 12, "key": "place:…", "kind": "forum", "label": "Allotment Swap" },
	"address": "place:<id>/thread/<id>",
	"fromVersion": 3, "version": 9,    // the post sequence read, from and to
	"readAt": "…",
	"turn": "…",                       // the turn root's item id, or null
	"topics": [{ "id": 40, "key": "topic:seed-library", "kind": "topic", "label": "Seed library" }]
}
```

**Reading the list.**

- Newest first by arrival. `limit` defaults to 50, max 200. When `next` isn't null, pass it back as
  `before=<next>` for older items (here the position is `before`, as chat's is `after`; `?cursor=` is
  400 `invalid_request`). An unreadable `before` reads as the newest page.
- Filters combine with AND. `channel` is a lowercase word. `author` and `locale` are canonical keys,
  exactly as they appear on items: tap an item's author to list "everything from them", its locale
  for "the thread it came from". `person:` keys are case-insensitive.
- `q` searches subject and body: every word must match, words are stemmed (`forums` finds `forum`),
  and the last word also matches as a prefix, so search-as-you-type works. Punctuation and operators
  are ignored. Up to 200 characters; nothing searchable left is 400 `invalid_query`.
- The list is not a change feed: a chat message's status changes don't move it. For a live
  conversation use `/messages`. Re-read the first page to see new arrivals (pull to refresh).

**Recall.** "Everything from X" is `?author=<key>`. "The thread this came from" is the item view's
`thread`, or `?locale=<its locale>` to page further. "What did this cause" is the item view's
`caused` (and `replies`, for email). Each item's `receiptId` links to the trail.

**Trust.** `instruction` means the item may direct the agent; `content` means it may only be read,
whatever it says. Show it, so the owner can see what the agent would act on. It's decided once, on
arrival: your chat (your session) → `instruction`; email from an organisation member's verified
address that Cloudflare vouched for (`dmarc=pass` in its own `Authentication-Results`, one `From`)
→ `instruction`; a delivery to a hook issued with `instruction` trust → `instruction`; the agent's
own replies, everyone else's email, a `content` hook's deliveries, and everything else → `content`.
Trust is never upgraded: the same email arriving again through another of the agent's addresses
keeps the first copy's trust (its item view shows each `via` path). An `instruction` item that
arrived by mail or webhook starts a turn, and its reply appears in chat (see "Chat").

**Webhooks (stage 7).** Issue a hook per outside system with `POST /api/agents/<id>/hooks` (see
"Agents"). The sender signs each delivery as [Standard Webhooks](https://www.standardwebhooks.com/)
v1, which the published libraries do:

```http
POST /hooks/agents/<agentId>/<hookId>
Content-Type: application/json
webhook-id: msg_2b7…                    // 1–128 visible characters, unique per delivery
webhook-timestamp: 1765540800           // Unix seconds, within five minutes of now
webhook-signature: v1,<base64 HMAC-SHA256 of "<id>.<timestamp>.<body>", keyed by the bytes after whsec_>

{ "subject": "Welcome", "text": "Post \"Welcome to Allotment Swap!\" in Allotment Swap", "source": "zapier" }
```

All body fields are optional: `text` is the body, else the whole payload is; `source` and anything
else is kept as metadata. The item's author is the hook (`hook:<hookId>`), whatever the payload
says. Up to 64 KiB. `webhook-signature` may hold several space-separated signatures; one match is
enough. Answers:

| Status | Code                | When                                                                                             |
| -----: | ------------------- | ------------------------------------------------------------------------------------------------ |
|    202 | —                   | `{ id, receiptId, duplicate, trust }`; the same `webhook-id` and body again is `duplicate: true` |
|    400 | `invalid_arrival`   | A missing or malformed header, or an empty body                                                  |
|    401 | `invalid_signature` | Wrong secret, changed body, or the wrong scheme for the URL                                      |
|    401 | `stale_signature`   | `webhook-timestamp` more than five minutes from now                                              |
|    404 | `hook_not_found`    | No such hook                                                                                     |
|    409 | `conflict`          | The same `webhook-id` with a different body; nothing stored                                      |
|    410 | `hook_revoked`      | The hook was revoked                                                                             |
|    413 | `too_large`         | Over 64 KiB                                                                                      |

Every 4xx is permanent; a 5xx is safe to retry with the same `webhook-id`. An `instruction` hook's
delivery starts a turn, within its scope and daily cap; over the cap it is stored, answered 202,
and starts nothing.

**The legacy webhook.** An agent that had a secret before stage 7 keeps it as the hook `legacy`, at
`POST /hooks/agents/<agentId>` with the old scheme (`X-Webhook-Signature`: hex HMAC-SHA256 of the
exact body, keyed with the secret's text), now as `content` only. `GET /api/agents/<id>/hook` shows
its URL and secret to an admin (404 when there is none); `POST` to it is 410 `gone`.

**Errors.** 400 `invalid_request` (unknown query field, including `cursor`), 400 `invalid_query`
(malformed `author`/`locale`/`channel`, or a search with nothing searchable), 404 `not_found` (no
such agent, another organisation's, or no such item), 503 `home_unavailable`.

## Suggested build order (each step unblocks the app)

1. **Done (2026-12-09).** Expo auth plugin and trusted scheme.
2. **Done (2026-12-09).** `/api/agents` JSON (list, birth, profile, edit, trail).
3. **Done (2026-12-09).** Chat send, plus fetching messages by polling. Messages and receipts in
   `AgentHome`, with no model yet: the agent replies "received". This proves the full round trip.
   See "Chat" above.
   **Done (2026-12-09).** The unified inbox (search and recall across channels) and the agent's
   signed webhook. See "Inbox" above. Email waits for an agent domain.
4. **Done (2026-12-09 to 2026-12-14).** Queue, consumer, owner key, and the model reply (agents
   stage 6), and each agent's models from its key's own list (models stage 1).
5. **Done (2026-12-13), streaming.** The live socket, token previews, the latest-messages read, and
   strict cursors. See "Chat" above. Push notifications are still to come.
6. **Done (2026-12-15), phone-only setup.** The organisation bootstrap ("Signing in"), model keys,
   and the full model picker with refresh and `connectionId` ("Thinking"). An account can now go
   from sign-up to a thinking agent without the web console.
7. Next, waiting on Sam's decisions in `questions.md`: push devices (Q11), then the activity feed
   and its read state (Q3, Q10), then artifacts (Q7–Q9).

## Things the app should not do

- Don't send `organizationId`, `actor`, or `userId` in any body. They come from the session, and a
  body that includes them is refused.
- Don't cache other people's agents' content past the session. Access can be revoked.
- Don't treat an agent's interpretation (its "why") as fact. Receipts are what happened;
  interpretations are the agent's fallible account of them.
