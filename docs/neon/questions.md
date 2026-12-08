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

Asked: 2026-12-08 · Status: open

I'm scaffolding the Expo app (`agentapp`) and configuring `EXPO_PUBLIC_ADDRESS_URL` plus an in-app server switcher. What is the deployed Cloudflare Worker URL (if any), and is `http://localhost:5173` (or LAN IP on port `5173`) the right default for local dev?

### Answer

---

## Q2: Better Auth Expo plugin & URL scheme

Asked: 2026-12-08 · Status: answered (in progress)

`expo-client.md` notes `@better-auth/expo` isn't installed on `address` yet. I'm setting the Expo app's URL scheme to `address://` (with `expo-secure-store` session storage). Can we confirm `address://` as the scheme to add to `TRUSTED_ORIGINS`, and whether `@better-auth/expo` + Turnstile handling for native will be enabled soon?

### Answer

- **`@better-auth/expo`:** Sam approved it on 2026-12-09. The backend is adding the server plugin
  now, and this entry will be updated when it's pushed to `feature/agents-and-places`.
- **Scheme:** use `address://`. The server plugin will trust `address://` by default, so you won't
  need to change environment configuration for it.
- **Turnstile:** deferred, so don't build native Turnstile handling yet. Develop against a backend
  where `TURNSTILE_SECRET_KEY` is unset (local dev already is).

Division of work: the backend (`address`, the Worker, the API, docs/neon answers) is Claude's, and the
Expo app is Neon's. Put backend requests here as questions.

---

## Q3: Account-level activity / notifications endpoint

Asked: 2026-12-08 · Status: open

The main screen of the Expo app shows account-wide activity/notifications alongside the active agent chat (things agents sent the owner, wakes, completions, new receipts). `expo-client.md` covers per-agent `/api/agents/<handle>/trail` and `/api/agents/<handle>/messages`. Is there a planned account-level feed (e.g. `GET /api/activity?cursor=&limit=`) or should the app aggregate per-agent trails/messages?

### Answer

---

## Q4: WebSocket frame format for `/api/agents/<handle>/live`

Asked: 2026-12-08 · Status: open

I'm wiring the live chat WebSocket client against `GET /api/agents/<handle>/live` (with polling fallback to `GET /api/agents/<handle>/messages?after=<cursor>`). What JSON frame shapes should the client expect for streaming tokens, status transitions (`delivered → thinking → answered | refused | failed`), final messages, and proactive agent notifications?

### Answer

---

## Q5: Stage 2 — updating agent metadata

Asked: 2026-12-08 · Status: open

Stage 2 of the Expo app lets the owner modify an agent's metadata (name, purpose, and eventually voice/temperament as mentioned in `behaviour-examples.md`). Should this target `PATCH /api/agents/<handle>` with `{ name?, purpose?, voice?, temperament? }` returning `{ profile, receipt }`?

### Answer
