import { createBilling, WebhookVerificationError } from '$lib/modules/billing/server';
import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, platform }) => {
	if (!platform) error(503, 'Platform bindings are unavailable.');

	// The whole request goes to the module: the provider signs the exact bytes it sent, and which
	// header carries the signature is the gateway adapter's knowledge, so this route knows nothing
	// about any particular payment provider.
	try {
		await createBilling(platform.env).handleWebhook(request);
	} catch (cause) {
		// A missing or unverifiable signature is permanent -- 400 tells the provider to stop retrying
		// a request we will never accept.
		if (cause instanceof WebhookVerificationError) error(400, cause.message);

		// Anything else (a database blip, a mapping failure) is potentially transient. Let it 500 so
		// the provider retries with backoff; `applyBillingEvent` has already released its idempotency
		// claim, so the retry gets a genuine second attempt rather than being skipped as a duplicate.
		console.error('billing webhook failed', cause);
		error(500, 'Failed to process billing event.');
	}

	return new Response(null, { status: 204 });
};
