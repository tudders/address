import { respond, unwrap } from '$lib/composition/agents-api';
import { envOf } from '$lib/composition/json-api';
import { hookRules } from '$lib/modules/agents/client';
import { createAgents } from '$lib/modules/agents/server';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// An agent's own webhook (features/agents/stage3). Anyone may call it; only a sender holding the
// agent's secret gets in. The body is read as raw text and handed on untouched, because the signature
// covers the exact bytes (docs/architecture/README.md, "Receiving webhooks"): no JSON parsing and no
// schema validation before verification.
//
// 202 with the item's id, also for a redelivery (`duplicate: true`), so a sender stops retrying.
// A bad signature, a missing secret, or a malformed body is permanent: 4xx, never retried. Anything
// else is a 5xx, and the retry is safe because a redelivery is the same item.

export const POST: RequestHandler = ({ params, request, platform }) =>
	respond(async () => {
		const agents = createAgents(envOf(platform));
		const payload = await request.text();
		const arrived = unwrap(
			await agents.receiveHook({
				handle: params.handle,
				payload,
				signature: request.headers.get(hookRules.signatureHeader)
			})
		);
		return json(
			{ id: arrived.item.id, receiptId: arrived.receipt.id, duplicate: arrived.duplicate },
			{ status: 202 }
		);
	});
