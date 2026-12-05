import { AuthRateLimiter } from '../../src/lib/modules/auth/adapters/cloudflare/auth-rate-limiter.do';

export { AuthRateLimiter };

export default {
	fetch(): Response {
		return new Response('auth-rate-limiter-ready');
	}
} satisfies ExportedHandler<Env>;
