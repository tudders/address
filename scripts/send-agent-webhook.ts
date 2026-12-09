// Signs a payload with an agent's own webhook secret (hex HMAC-SHA256 over the raw body, the same
// scheme as scripts/send-test-webhook.ts) and POSTs it to the agent's webhook. Usage:
//
//   bun run scripts/send-agent-webhook.ts <handle> <secret>                      # sample payload
//   bun run scripts/send-agent-webhook.ts <handle> <secret> '{"id":"evt_1","text":"Hello"}'
//   AGENT_HOOK_BASE=http://127.0.0.1:4173 bun run scripts/send-agent-webhook.ts scout <secret>
//
// The secret is on the agent's page (Addresses → Show secret) or from GET /api/agents/<handle>/hook.

const [handle, secret, given] = process.argv.slice(2);
if (!handle || !secret) {
	console.error('Usage: bun run scripts/send-agent-webhook.ts <handle> <secret> [payload]');
	process.exit(1);
}

const base = process.env.AGENT_HOOK_BASE ?? 'http://localhost:5173';
const payload =
	given ??
	JSON.stringify({
		id: `evt_${crypto.randomUUID()}`,
		type: 'instruction',
		source: 'script',
		subject: 'Hello',
		text: 'Sent by scripts/send-agent-webhook.ts'
	});

const encoder = new TextEncoder();
const key = await crypto.subtle.importKey(
	'raw',
	encoder.encode(secret),
	{ name: 'HMAC', hash: 'SHA-256' },
	false,
	['sign']
);
const signature = Array.from(
	new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload))),
	(byte) => byte.toString(16).padStart(2, '0')
).join('');

const url = `${base}/hooks/agents/${handle}`;
const response = await fetch(url, {
	method: 'POST',
	headers: { 'content-type': 'application/json', 'x-webhook-signature': signature },
	body: payload
});
const body = await response.text();
if (response.status === 202) {
	console.info(`Delivered to ${url}: ${body}`);
} else {
	console.error(`${response.status} ${response.statusText}: ${body}`);
	process.exit(1);
}
