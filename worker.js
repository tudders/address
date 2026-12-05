// @ts-nocheck
// SvelteKit writes its generated Worker to .svelte-kit-output/cloudflare/_worker.js.
// This stable wrapper adds non-fetch exports required by Cloudflare.
import svelteKitWorker from './.svelte-kit-output/cloudflare/_worker.js';
import { AuthRateLimiter } from './src/lib/modules/auth/adapters/cloudflare/auth-rate-limiter.do.ts';

export { AuthRateLimiter };
export default svelteKitWorker;
