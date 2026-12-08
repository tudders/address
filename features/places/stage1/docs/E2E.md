# Places — stage 1 E2E

| Journey                                                                                                | Done-def | Surface        | States              |
| ------------------------------------------------------------------------------------------------------ | -------- | -------------- | ------------------- |
| Sign in → Places (empty) → create `e2e-<n>` → land on the place → start a thread → reply to the opener | 1, 3     | Browser        | empty, success      |
| Same place → receipts show `create place`, `create thread`, `post` (depth 1), `post`                   | 4        | Browser        | success             |
| Create the same slug again → "taken" message, no second listing                                        | 1        | Browser        | error               |
| `GET /api/places/<slug>` (org place, signed out) → 404; public place → description with operations     | 5        | HTTP           | permission, success |
| `POST /api/places/<slug>/threads` signed out on a public place → 403                                   | 5        | HTTP           | permission          |
| Places, place, and thread pages at 390px width have no horizontal scroll                               | —        | Browser narrow | narrow              |

Automated in `tests/e2e/places.e2e.ts`; HTTP journeys also exercised by hand with `curl` during
integration.
