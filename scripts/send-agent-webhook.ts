// Sends a signed delivery to one of an agent's webhooks (agents stage 7). Usage:
//
//   bun run scripts/send-agent-webhook.ts <hook url> <secret>                        # sample payload
//   bun run scripts/send-agent-webhook.ts <hook url> <secret> '{"text":"Hello"}'
//   bun run scripts/send-agent-webhook.ts <hook url> <secret> '{"text":"Hello"}' --id evt_1
//   bun run scripts/send-agent-webhook.ts <legacy url> <secret> --legacy
//
// The hook URL and its `whsec_` secret are shown once, when an admin issues the hook (the agent's
// page, Webhooks; or `POST /api/agents/<id>/hooks`). Deliveries are signed as Standard Webhooks v1:
// `webhook-id` (a new id per run, or `--id`), `webhook-timestamp` (now, in Unix seconds), and
// `webhook-signature: v1,<base64 HMAC-SHA256 of id.timestamp.body>`, keyed by the secret's bytes.
//
// `--legacy` signs the pre-stage-7 way instead (hex HMAC-SHA256 of the body in `x-webhook-signature`),
// which only the legacy hook at `/hooks/agents/<agentId>` accepts; its secret is on the agent's page
// (Webhooks, Show secret) or from `GET /api/agents/<id>/hook`.

import { signV1 } from '../src/lib/modules/agents/adapters/cloudflare/hook-signature';

const args = process.argv.slice(2);
const legacy = args.includes('--legacy');
const idAt = args.indexOf('--id');
const givenId = idAt >= 0 ? args[idAt + 1] : undefined;
const positional = args.filter(
	(arg, index) => arg !== '--legacy' && (idAt < 0 || (index !== idAt && index !== idAt + 1))
);
const [url, secret, given] = positional;
if (!url || !secret || (idAt >= 0 && !givenId)) {
	console.error(
		'Usage: bun run scripts/send-agent-webhook.ts <hook url> <secret> [payload] [--id <webhook-id>] [--legacy]'
	);
	process.exit(1);
}

const payload =
	given ??
	JSON.stringify({
		subject: 'Hello',
		text: 'Sent by scripts/send-agent-webhook.ts'
	});

async function legacySignature(body: string): Promise<string> {
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	return Array.from(
		new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body))),
		(byte) => byte.toString(16).padStart(2, '0')
	).join('');
}

const headers: Record<string, string> = { 'content-type': 'application/json' };
if (legacy) {
	headers['x-webhook-signature'] = await legacySignature(payload);
} else {
	const id = givenId ?? `msg_${crypto.randomUUID()}`;
	const timestamp = Math.floor(Date.now() / 1000);
	headers['webhook-id'] = id;
	headers['webhook-timestamp'] = String(timestamp);
	headers['webhook-signature'] = await signV1(secret, id, timestamp, payload);
}

const response = await fetch(url, { method: 'POST', headers, body: payload });
const body = await response.text();
if (response.status === 202) {
	console.info(`Delivered to ${url}: ${body}`);
} else {
	console.error(`${response.status} ${response.statusText}: ${body}`);
	process.exit(1);
}
