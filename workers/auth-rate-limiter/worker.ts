import { AuthRateLimiter } from '../../src/lib/modules/auth/adapters/cloudflare/auth-rate-limiter.do';
import { AgentHome } from '../../src/lib/modules/agents/adapters/cloudflare/agent-home.do';
import { PlaceHome } from '../../src/lib/modules/places/adapters/cloudflare/place-home.do';
import { ThinkingLedger } from '../../src/lib/modules/thinking/adapters/cloudflare/thinking-ledger.do';
import { ThinkingRollup } from '../../src/lib/modules/thinking/adapters/cloudflare/thinking-rollup.do';

// The local Durable Object runtime for `bun run dev`: Vite's platform proxy cannot host classes, so
// every Durable Object the app binds is served from here. Production hosts them in `worker.js`.
export { AgentHome, AuthRateLimiter, PlaceHome, ThinkingLedger, ThinkingRollup };

export default {
	fetch(): Response {
		return new Response('auth-rate-limiter-ready');
	}
} satisfies ExportedHandler<Env>;
