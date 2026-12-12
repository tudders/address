// @ts-nocheck
// SvelteKit writes its generated Worker to .svelte-kit-output/cloudflare/_worker.js.
// This stable wrapper adds non-fetch exports required by Cloudflare.
import svelteKitWorker from './.svelte-kit-output/cloudflare/_worker.js';
import { AuthRateLimiter } from './src/lib/modules/auth/adapters/cloudflare/auth-rate-limiter.do.ts';
import { AgentHome } from './src/lib/modules/agents/adapters/cloudflare/agent-home.do.ts';
import { PlaceHome } from './src/lib/modules/places/adapters/cloudflare/place-home.do.ts';
import { ThinkingLedger } from './src/lib/modules/thinking/adapters/cloudflare/thinking-ledger.do.ts';
import { ThinkingRollup } from './src/lib/modules/thinking/adapters/cloudflare/thinking-rollup.do.ts';

export { AgentHome, AuthRateLimiter, PlaceHome, ThinkingLedger, ThinkingRollup };

/** `max_retries` of the `address-turns` consumer in wrangler.jsonc: attempt 1 plus three retries. */
const turnRetries = 3;

export default {
	...svelteKitWorker,

	// The turns Queue (`address-turns`, agents stage 6). Each message is a pointer to a chat message
	// or an approved action; the app runs the turn in its internal `/hooks/turns` route, handed the
	// message with a token made up for this one call and passed only in this call's env, as `email()`
	// does below. One at a time: the consumer already runs alone (`max_concurrency: 1`), and a turn's
	// model call is the slow part either way. 200 acknowledges; anything else, or a throw, retries
	// after 2^attempt seconds. The final attempt is marked, so the route settles the message `failed`
	// rather than leaving it `thinking`.
	async queue(batch, env, ctx) {
		for (const message of batch.messages) {
			const token = crypto.randomUUID();
			try {
				const response = await svelteKitWorker.fetch(
					new Request('https://agent-turns.internal/hooks/turns', {
						method: 'POST',
						headers: {
							'content-type': 'application/json',
							'x-turn-token': token,
							'x-turn-attempt': String(message.attempts),
							'x-turn-final': String(message.attempts > turnRetries)
						},
						body: JSON.stringify(message.body ?? null)
					}),
					{ ...env, AGENT_TURN_TOKEN: token },
					ctx
				);
				if (response.status === 200) {
					message.ack();
					continue;
				}
				console.error(`turns: attempt ${message.attempts} answered ${response.status}`);
			} catch (cause) {
				console.error(`turns: attempt ${message.attempts} threw`, cause);
			}
			message.retry({ delaySeconds: 2 ** message.attempts });
		}
	},

	// Mail to `<handle>@<AGENT_EMAIL_DOMAIN>`, from a Cloudflare Email Routing catch-all. The app owns
	// what happens to it, so the message is handed to the app's internal `/hooks/mail` route with a
	// token made up for this one call and passed only in this call's env: nothing outside can reach
	// that route. A 4xx is a permanent refusal (bounced with its reason); anything else unexpected
	// throws, and Email Routing retries.
	async email(message, env, ctx) {
		const token = crypto.randomUUID();
		const response = await svelteKitWorker.fetch(
			new Request('https://agent-mail.internal/hooks/mail', {
				method: 'POST',
				headers: {
					'content-type': 'message/rfc822',
					'x-agent-mail-token': token,
					'x-envelope-from': message.from,
					'x-envelope-to': message.to
				},
				body: message.raw
			}),
			{ ...env, AGENT_MAIL_TOKEN: token },
			ctx
		);
		if (response.status === 202) return;
		if (response.status >= 400 && response.status < 500) {
			const body = await response.json().catch(() => null);
			message.setReject(body?.error?.message ?? 'This agent cannot take that message.');
			return;
		}
		throw new Error(`Agent mail failed with ${response.status}; Email Routing will retry.`);
	}
};
