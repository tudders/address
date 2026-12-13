import { upgradeLive } from '$lib/composition/live';
import type { RequestHandler } from './$types';

// The live socket for one agent's conversation (docs/neon/expo-client.md, "Live"): a WebSocket the
// agent's home accepts and pushes `ready`, `message`, `token`, and `approval` frames on. It only
// receives; messages are still sent with `POST ../messages`.
//
// Any member of the owning organisation may open it. A refusal is a socket accepted and closed with
// a 4xxx code (4401, 4403, 4404, 4400, 4429), so a browser can read why. The whole upgrade lives in
// one helper, which reads and validates the query (`after`, `resume`, `gap`) itself.

export const GET: RequestHandler = ({ params, request, url, locals, platform }) =>
	upgradeLive({ agentId: params.agent, request, url, locals, platform });
