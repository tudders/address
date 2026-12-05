// Signs a payload the way the webhooks module's test source expects (hex HMAC-SHA256 over the raw
// body) and POSTs it to a running app. Usage:
//
//   bun run webhook:send                                  # sample payload -> localhost:5173
//   bun run webhook:send '{"id":"evt_42","type":"x.y"}'   # your payload (id and type required)
//   WEBHOOK_URL=http://127.0.0.1:4173/api/webhooks/test bun run webhook:send
//
// The secret comes from WEBHOOK_TEST_SECRET, falling back to the value in .dev.vars.

async function resolveSecret(): Promise<string> {
	if (process.env.WEBHOOK_TEST_SECRET) return process.env.WEBHOOK_TEST_SECRET;

	const devVars = Bun.file('.dev.vars');
	if (await devVars.exists()) {
		const match = (await devVars.text()).match(/^WEBHOOK_TEST_SECRET=(.+)$/m);
		if (match) return match[1].trim();
	}

	console.error(
		'WEBHOOK_TEST_SECRET is not set. Export it or add it to .dev.vars (see .dev.vars.example), ' +
			'and start the app with the same value.'
	);
	process.exit(1);
}

const url = process.env.WEBHOOK_URL ?? 'http://localhost:5173/api/webhooks/test';
const payload =
	process.argv[2] ??
	JSON.stringify({
		id: `evt_${crypto.randomUUID()}`,
		type: 'test.ping',
		message: 'Sent by scripts/send-test-webhook.ts'
	});

const encoder = new TextEncoder();
const key = await crypto.subtle.importKey(
	'raw',
	encoder.encode(await resolveSecret()),
	{ name: 'HMAC', hash: 'SHA-256' },
	false,
	['sign']
);
const signature = Array.from(
	new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload))),
	(byte) => byte.toString(16).padStart(2, '0')
).join('');

const response = await fetch(url, {
	method: 'POST',
	headers: { 'content-type': 'application/json', 'x-webhook-signature': signature },
	body: payload
});

if (response.status === 204) {
	console.info(
		`Delivered to ${url}. See it at /app/webhooks (a resend of the same id is a no-op).`
	);
} else {
	console.error(`${response.status} ${response.statusText}: ${await response.text()}`);
	process.exit(1);
}
