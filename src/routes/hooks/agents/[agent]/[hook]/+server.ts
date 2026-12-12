import { deliverToHook } from '$lib/composition/agents-api';
import type { RequestHandler } from './$types';

// One of an agent's issued webhooks (agents stage 7). Anyone may call it; only a sender holding this
// hook's secret gets in. Signed as Standard Webhooks v1: `webhook-id`, `webhook-timestamp`, and
// `webhook-signature` (`v1,<base64 HMAC-SHA256 of id.timestamp.body>`), within five minutes of now.
// `webhook-id` is the redelivery key. The body is read raw: the signature covers the exact bytes.
// Trust, scope, and the daily cap are the hook's, never the payload's.

export const POST: RequestHandler = ({ params, request, platform }) =>
	deliverToHook(platform, request, params.agent, params.hook);
