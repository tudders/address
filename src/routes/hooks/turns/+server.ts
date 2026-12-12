import { envOf } from '$lib/composition/json-api';
import { consumeTurn, turnPortsFor } from '$lib/composition/turns';
import { rawDatabase } from '$lib/platform/database/session';
import { createValidator } from '$lib/shared/validation';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// One message from the turns Queue (`address-turns`, agents stage 6). Not a public endpoint: the
// Worker's `queue()` handler (worker.js) hands each message to the app through this route, with a
// token it makes up for that one call and passes in the call's own `env`, as `email()` does for
// `/hooks/mail`. No request from outside ever carries that env, so from outside this route does not
// exist (404).
//
// The body is the queue message, JSON pointers only. `x-turn-attempt` is the delivery's attempt
// (1 first) and `x-turn-final` says no retry follows. 200 acknowledges: done, nothing to do, a
// malformed message (logged), or a final attempt that settled the message `failed`. 503 asks the
// Queue to retry.

const id = { type: 'string', minLength: 1, maxLength: 128 };

/** The queue message's outline; `consumeTurn` checks the rest (which id goes with which kind). */
const turnMessage = createValidator<unknown>({
	type: 'object',
	required: ['v', 'kind', 'agentId'],
	properties: {
		v: { type: 'number', enum: [1] },
		kind: { type: 'string', enum: ['turn', 'action'] },
		agentId: id,
		messageId: id,
		actionId: id,
		homeRows: { type: 'number', minimum: 0 }
	}
});

/** Made up by worker.js per call; never configured. Kept off `Env` so nothing else can read it. */
type TurnEnv = Env & { AGENT_TURN_TOKEN?: string };

export const POST: RequestHandler = async ({ request, platform }) => {
	const env = envOf(platform) as TurnEnv;
	const token = env.AGENT_TURN_TOKEN;
	if (!token || request.headers.get('x-turn-token') !== token) error(404, 'Not found');

	const attempt = Math.max(
		1,
		Number.parseInt(request.headers.get('x-turn-attempt') ?? '1', 10) || 1
	);
	const final = request.headers.get('x-turn-final') === 'true';
	const parsed = turnMessage.parse(await request.json().catch(() => null));
	if (!parsed.ok) {
		// Acknowledged, never retried: a message that is not one will not become one.
		console.error('turns: a malformed message was acknowledged', parsed.message);
		return json({ consumed: 'malformed' });
	}
	const body = parsed.value;

	// The authority re-check reads the D1 primary, never the replica the hooks session reads from.
	const primary = rawDatabase(platform!).withSession('first-primary');
	try {
		const ports = turnPortsFor(env, primary);
		const consumed = await consumeTurn(ports, body, { attempt, final });
		return json({ consumed });
	} catch (cause) {
		console.error('turns: attempt failed; the Queue will retry', cause);
		return json({ consumed: 'retry' }, { status: 503 });
	}
};
