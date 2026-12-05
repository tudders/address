import {
	createWebhooks,
	MalformedDeliveryError,
	WebhookVerificationError
} from '$lib/modules/webhooks/server';
import { isWebhookSourceId } from '$lib/modules/webhooks/client';
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, params, platform }) => {
	if (!platform) error(503, 'Platform bindings are unavailable.');

	// The source catalog, not this route, decides which senders exist. An unknown source is a 404
	// exactly like any other URL that does not exist.
	if (!isWebhookSourceId(params.source)) error(404, `Unknown webhook source "${params.source}".`);

	const signature = request.headers.get('x-webhook-signature');
	if (!signature) error(400, 'Missing x-webhook-signature header.');

	// Read the body as raw text, never as JSON: the signature is over the exact bytes sent. This is
	// the sanctioned exception to route-boundary payload validation -- see docs/architecture/README.md.
	const payload = await request.text();

	try {
		await createWebhooks(platform.env).receive({ source: params.source, payload, signature });
	} catch (cause) {
		// A bad signature or a malformed body is permanent -- 400 tells the sender to stop retrying
		// bytes we will never accept.
		if (cause instanceof WebhookVerificationError) error(400, cause.message);
		if (cause instanceof MalformedDeliveryError) error(400, cause.message);

		// Anything else (a database blip) is potentially transient. Let it 500 so the sender retries;
		// recording is idempotent, so the retry cannot produce a second row.
		console.error('webhook receive failed', cause);
		error(500, 'Failed to record the webhook delivery.');
	}

	// A duplicate gets the same 204 as the original: from the sender's perspective the delivery
	// succeeded, and any other answer would make it retry forever.
	return new Response(null, { status: 204 });
};
