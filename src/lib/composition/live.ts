// Live chat's two edges (agents stage 8), where `agents` meets `auth`:
//
// - the WebSocket upgrade behind `GET /api/agents/<id>/live`: the session, then the member row read
//   from D1, then the agent's home, which checks ownership and accepts the socket;
// - a removed member's sockets, closed on every agent of the organisation they left.
//
// The contract is documented for clients in docs/neon/expo-client.md ("Live").

import {
	closingFrame,
	createAgents,
	isAgentId,
	leaseUntil,
	liveClosings,
	type LiveCloseReason,
	type ViewerClosed
} from '$lib/modules/agents/server';
import { createMembershipReader, type MembershipEvents } from '$lib/modules/auth/server';
import { createValidator } from '$lib/shared/validation';

import { apiError } from './json-api';
import { metersFor, type LivePoint } from './meters';

/** What the upgrade needs from a request: the same whether a route or `handle` gives it. */
export interface LiveUpgrade {
	readonly agentId: string;
	readonly request: Request;
	readonly url: URL;
	readonly locals: Pick<App.Locals, 'user' | 'session'>;
	readonly platform: App.Platform | undefined;
}

/**
 * How a refusal becomes a socket: accepted and closed at once with the reason's code, so a browser,
 * which cannot read the status of a failed upgrade, can tell why. The pair is never handed to the
 * home. Unit tests pass their own, because Node has neither `WebSocketPair` nor a `101`.
 */
export interface LiveSockets {
	refuse(reason: LiveCloseReason): Response;
}

export const workerSockets: LiveSockets = {
	refuse(reason) {
		const pair = new WebSocketPair();
		const server = pair[1];
		server.accept();
		server.send(JSON.stringify(closingFrame(reason)));
		server.close(liveClosings[reason].code, reason);
		return new Response(null, { status: 101, webSocket: pair[0] });
	}
};

// `after` is the feed cursor to continue from. `resume` and `gap` are what the client says ended
// its last socket and how long it went without one: telemetry, so a value that is not a number is
// dropped and never refuses the socket.
const liveQuery = createValidator<{ after?: string; resume?: string; gap?: string }>({
	type: 'object',
	properties: {
		after: { type: 'string', maxLength: 1024 },
		resume: { type: 'string', maxLength: 64 },
		gap: { type: 'string', maxLength: 64 }
	}
});

const dayMs = 24 * 60 * 60 * 1000;

/** A WebSocket close code as a client reports it, or null for anything that is not one. */
function closeCodeOf(value: string | undefined): number | null {
	if (!value || !/^[0-9]{4}$/.test(value)) return null;
	const code = Number(value);
	return code >= 1000 && code <= 4999 ? code : null;
}

/** Milliseconds without a socket, capped at one day; null for anything that is not a count. */
function gapOf(value: string | undefined): number | null {
	if (!value || !/^[0-9]{1,12}$/.test(value)) return null;
	return Math.min(Number(value), dayMs);
}

/** The home's refusals (`AgentHomes.live`), by status. An unowned home nobody adopted is not found. */
const homeRefusals: Readonly<
	Record<number, { reason: LiveCloseReason; outcome: LivePoint['outcome'] }>
> = {
	400: { reason: 'invalid_cursor', outcome: 'refused_cursor' },
	404: { reason: 'not_found', outcome: 'refused_agent' },
	409: { reason: 'not_found', outcome: 'refused_agent' },
	429: { reason: 'too_many', outcome: 'refused_too_many' }
};

const unavailable = () =>
	apiError(503, 'home_unavailable', 'Live updates are unavailable right now. Try again shortly.');

/**
 * Answers `GET /api/agents/<id>/live`: the whole upgrade, in one place.
 *
 * The route calls it today. It takes nothing a `+server.ts` has that `handle` lacks, so if a `101`
 * turns out not to survive SvelteKit's response handling on some path, `hooks.server.ts` can call
 * it before `resolve`, after the same session read, and nothing here changes (plan, "Where the code
 * differs").
 *
 * A handshake from another site's page is refused first (`403 forbidden_origin`).
 *
 * Any member may watch. The member row is read from D1 through the request's session, never taken
 * from the role cached in the cookie: the cache can say "member" for a minute after a removal, and
 * a socket outlives a request by a long way. It is the one read here, once per upgrade.
 *
 * One `live` meter point per upgrade, opened or refused, with what the client reported about its
 * last socket. Ids and enums only: never the viewer.
 */
export async function upgradeLive(
	input: LiveUpgrade,
	sockets: LiveSockets = workerSockets
): Promise<Response> {
	const { agentId, request, url, locals, platform } = input;
	if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
		return apiError(426, 'upgrade_required', 'Open this address as a WebSocket.');
	}
	// The session rides on a cookie, and a browser sends `Origin` on every WebSocket handshake but
	// applies no same-origin rule to it. So another site's page is refused here, as plain HTTP and
	// before any read: it is given no socket to learn a close code from. A client that sends no
	// `Origin` is not a browser page, and is held to the session like any other API call.
	const origin = request.headers.get('origin');
	if (origin !== null && origin !== url.origin) {
		return apiError(403, 'forbidden_origin', 'Live updates open only from this app.');
	}
	if (!platform) return apiError(503, 'platform_unavailable', 'Platform bindings are unavailable.');
	const env = platform.env;

	const parsed = liveQuery.parse(Object.fromEntries(url.searchParams));
	const query = parsed.ok ? parsed.value : {};
	// An id that can never name an agent is not worth a point: `index1` holds agent ids only.
	const meters = isAgentId(agentId) ? metersFor(env) : null;
	const point = (outcome: LivePoint['outcome'], catchUp = 0) =>
		meters?.live({
			agentId,
			outcome,
			resumeCode: closeCodeOf(query.resume),
			gapMs: gapOf(query.gap),
			catchUp
		});
	const refuse = (reason: LiveCloseReason, outcome: LivePoint['outcome']) => {
		point(outcome);
		return sockets.refuse(reason);
	};

	const user = locals.user;
	if (!user) return refuse('unauthenticated', 'refused_session');
	const organizationId = locals.session?.activeOrganizationId;
	if (!organizationId) return refuse('not_a_member', 'refused_member');
	const home = createAgents(env).open(organizationId, agentId);
	if (!home) return refuse('not_found', 'refused_agent');

	let answer: Response;
	try {
		const role = await createMembershipReader(env.DB).roleOf(organizationId, user.id);
		if (!role) return refuse('not_a_member', 'refused_member');
		// An `after` too long to be a cursor. The home refuses every other bad one.
		if (!parsed.ok) return refuse('invalid_cursor', 'refused_cursor');

		const expiresAt = new Date(locals.session?.expiresAt ?? Number.NaN).getTime();
		answer = await home.live(
			{
				viewer: `user:${user.id}`,
				until: leaseUntil(Date.now(), Number.isNaN(expiresAt) ? null : expiresAt),
				// Only an absent `after` is "no cursor": an empty one is refused by the home.
				after: query.after ?? null
			},
			request
		);
	} catch (cause) {
		console.error('live: the upgrade could not be answered', cause);
		return unavailable();
	}

	if (answer.status === 101) {
		point('opened', Number(answer.headers.get('x-live-catch-up')) || 0);
		return answer;
	}
	const refusal = homeRefusals[answer.status];
	if (!refusal) {
		console.error('live: the home answered the upgrade with', answer.status);
		return unavailable();
	}
	return refuse(refusal.reason, refusal.outcome);
}

/**
 * Closes a removed member's live sockets on the organisation's agents: one directory read and up to
 * five home calls, none of which writes a row. The lease is the backstop for a home this misses.
 */
export async function closeLiveViewer(
	env: Env,
	organizationId: string,
	userId: string
): Promise<ViewerClosed> {
	const closed = await createAgents(env).closeViewer(organizationId, `user:${userId}`);
	if (closed.failed > 0) {
		console.error(
			`live: ${closed.failed} of ${closed.agents} homes could not be told a member was removed`
		);
	}
	return closed;
}

/** What `auth` is given to tell about membership changes (`hooks.server.ts` passes it on). */
export function membershipEventsFor(env: Env): MembershipEvents {
	return {
		memberRemoved: async (organizationId, userId) => {
			await closeLiveViewer(env, organizationId, userId);
		}
	};
}
