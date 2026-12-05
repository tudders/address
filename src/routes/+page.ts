// Deliberately not prerendered.
//
// `hooks.server.ts` resolves a session on every request, and a prerendered route may not touch
// `platform.env` -- so with `prerender = true` this page 500s as soon as a `.dev.vars` exists, which
// is the very first thing the setup instructions tell you to create.
//
// SSR is the better default here regardless: a landing page almost always wants to know whether you
// are already signed in ("Sign in" vs "Open app"), and a prerendered page cannot.
export const prerender = false;
