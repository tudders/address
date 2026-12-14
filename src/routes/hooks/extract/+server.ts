import { consumeExtraction, extractPortsFor } from '$lib/composition/extract';
import { envOf } from '$lib/composition/json-api';
import { parseExtractPointer } from '$lib/modules/agents/server';
import { createValidator } from '$lib/shared/validation';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// One message from the extraction Queue (`address-extract`, agents recall R1). Not a public
// endpoint: the Worker's `queue()` handler (worker.js) hands each message to the app through this
// route, with a token it makes up for that one call and passes in the call's own `env`, exactly as
// it does for `/hooks/turns`. No request from outside ever carries that env, so from outside this
// route does not exist (404).
//
// The body is the queue message: a pointer to a range of one home's items, never a body.
// `x-extract-attempt` is the delivery's attempt (1 first) and `x-extract-final` says no retry
// follows. 200 acknowledges: written back, nothing to do, refused (no key, no budget), a malformed
// message (logged), or a final attempt that wrote nothing. 503 asks the Queue to retry.

/** The queue message's outline; `parseExtractPointer` checks the rest (a range, a version). */
const extractMessage = createValidator<unknown>({
	type: 'object',
	required: ['agentId', 'from', 'to', 'version'],
	properties: {
		agentId: { type: 'string', minLength: 1, maxLength: 128 },
		from: { type: 'number', minimum: 0 },
		to: { type: 'number', minimum: 0 },
		version: { type: 'number', minimum: 1 }
	}
});

/** Made up by worker.js per call; never configured. Kept off `Env` so nothing else can read it. */
type ExtractEnv = Env & { AGENT_EXTRACT_TOKEN?: string };

export const POST: RequestHandler = async ({ request, platform }) => {
	const env = envOf(platform) as ExtractEnv;
	const token = env.AGENT_EXTRACT_TOKEN;
	if (!token || request.headers.get('x-extract-token') !== token) error(404, 'Not found');

	const attempt = Math.max(
		1,
		Number.parseInt(request.headers.get('x-extract-attempt') ?? '1', 10) || 1
	);
	const final = request.headers.get('x-extract-final') === 'true';
	const parsed = extractMessage.parse(await request.json().catch(() => null));
	const pointer = parsed.ok ? parseExtractPointer(parsed.value) : null;
	if (!pointer) {
		// Acknowledged, never retried: a message that is not a pointer will not become one.
		console.error('extract: a malformed message was acknowledged');
		return json({ consumed: 'malformed' });
	}

	try {
		const consumed = await consumeExtraction(extractPortsFor(env), pointer, { attempt, final });
		return json({ consumed });
	} catch (cause) {
		console.error('extract: attempt failed; the Queue will retry', cause);
		return json({ consumed: 'retry' }, { status: 503 });
	}
};
