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

/** `max_retries` of the `address-extract` consumer in wrangler.jsonc: attempt 1 plus three retries. */
const extractRetries = 3;

/**
 * Each Queue's internal route, the prefix of its token and attempt headers, the env var its token
 * is passed in, and its consumer's `max_retries`, so the final attempt can be marked.
 */
const consumers = {
	'address-turns': {
		url: 'https://agent-turns.internal/hooks/turns',
		header: 'x-turn',
		tokenVar: 'AGENT_TURN_TOKEN',
		retries: turnRetries,
		label: 'turns'
	},
	'address-extract': {
		url: 'https://agent-extract.internal/hooks/extract',
		header: 'x-extract',
		tokenVar: 'AGENT_EXTRACT_TOKEN',
		retries: extractRetries,
		label: 'extract'
	}
};

/** Where SvelteKit puts built files, each named by its content hash. */
const immutablePrefix = '/_app/immutable/';

export default {
	...svelteKitWorker,

	// SvelteKit's `_headers` marks everything under `/_app/immutable/` immutable for a year, and the
	// assets layer applies that to a 404 too. A browser that asks for a new file in the seconds a
	// deploy takes to reach every edge would then keep the 404, and an app that cannot start, until
	// its cache is cleared. A missing file is sent `no-store`, so a reload recovers.
	async fetch(request, env, ctx) {
		const response = await svelteKitWorker.fetch(request, env, ctx);
		if (response.status !== 404 || !new URL(request.url).pathname.startsWith(immutablePrefix)) {
			return response;
		}
		const headers = new Headers(response.headers);
		headers.set('cache-control', 'no-store');
		return new Response(response.body, { status: 404, statusText: response.statusText, headers });
	},

	// The Queues, dispatched on the queue's name. `address-turns` (agents stage 6): each message is a
	// pointer to a chat message or an approved action, and the app runs the turn in its internal
	// `/hooks/turns` route. `address-extract` (recall R1): each message is a pointer to a range of a
	// home's items, extracted in `/hooks/extract`. Either way the message is handed to the app with a
	// token made up for this one call and passed only in this call's env, as `email()` does below.
	// One at a time: each consumer already runs alone (`max_concurrency: 1`), and the model call is
	// the slow part either way. 200 acknowledges; anything else, or a throw, retries after
	// 2^attempt seconds. The final attempt is marked, so the route can settle rather than retry: a
	// turn's message is settled `failed` rather than left `thinking`, an extraction batch is
	// acknowledged with nothing written.
	async queue(batch, env, ctx) {
		const consumer = consumers[batch.queue];
		if (!consumer) {
			// A queue bound to this Worker with no route above: never acknowledged, so nothing is lost
			// silently; its messages retry until the consumer's `max_retries` ends them.
			console.error(`queue: no consumer for ${batch.queue}`);
			batch.retryAll();
			return;
		}
		for (const message of batch.messages) {
			const token = crypto.randomUUID();
			try {
				const response = await svelteKitWorker.fetch(
					new Request(consumer.url, {
						method: 'POST',
						headers: {
							'content-type': 'application/json',
							[`${consumer.header}-token`]: token,
							[`${consumer.header}-attempt`]: String(message.attempts),
							[`${consumer.header}-final`]: String(message.attempts > consumer.retries)
						},
						body: JSON.stringify(message.body ?? null)
					}),
					{ ...env, [consumer.tokenVar]: token },
					ctx
				);
				if (response.status === 200) {
					message.ack();
					continue;
				}
				console.error(`${consumer.label}: attempt ${message.attempts} answered ${response.status}`);
			} catch (cause) {
				console.error(`${consumer.label}: attempt ${message.attempts} threw`, cause);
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
