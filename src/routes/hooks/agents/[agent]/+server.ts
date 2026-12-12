import { deliverToHook } from '$lib/composition/agents-api';
import type { RequestHandler } from './$types';

// The legacy webhook (agents stage 3): the secret an agent could have before stage 7, migrated to the
// hook `legacy` with `content` trust and its old scheme (hex HMAC-SHA256 of the raw body in
// `x-webhook-signature`). Reachable only here. Its deliveries are stored and read, and never act.
// Issued hooks take deliveries at `/hooks/agents/<agentId>/<hookId>`.

export const POST: RequestHandler = ({ params, request, platform }) =>
	deliverToHook(platform, request, params.agent, null);
