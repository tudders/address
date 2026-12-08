// @ts-nocheck
// SvelteKit writes its generated Worker to .svelte-kit-output/cloudflare/_worker.js.
// This stable wrapper adds non-fetch exports required by Cloudflare.
import svelteKitWorker from './.svelte-kit-output/cloudflare/_worker.js';
import { AuthRateLimiter } from './src/lib/modules/auth/adapters/cloudflare/auth-rate-limiter.do.ts';
import { AgentHome } from './src/lib/modules/agents/adapters/cloudflare/agent-home.do.ts';
import { PlaceHome } from './src/lib/modules/places/adapters/cloudflare/place-home.do.ts';

export { AgentHome, AuthRateLimiter, PlaceHome };
export default svelteKitWorker;
