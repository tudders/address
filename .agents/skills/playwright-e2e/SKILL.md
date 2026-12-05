---
name: playwright-e2e
description: Create, debug, or maintain Playwright browser tests for this repository. Use for critical user journeys, authentication flows, responsive UI checks, browser regressions, traces, and GitHub Actions E2E failures.
---

# Playwright E2E

Test behavior visible to a user rather than component implementation details.

1. Place tests under `tests/e2e` and use role, label, placeholder, or visible-text locators.
2. Let `playwright.config.ts` start the built Worker through `preview:e2e`.
3. Use the local fixed OTP only in the E2E environment; never weaken production authentication.
4. Cover the happy path plus the highest-value rejection or redirect path.
5. Keep tests isolated and order-independent. Create their state through public UI or API boundaries.
6. Retain traces, screenshots, and the HTML report on CI failure.
7. Run the specific test first, then `bun run test:e2e` before handoff.

Do not use arbitrary timeouts. Wait on user-visible states or network outcomes.
