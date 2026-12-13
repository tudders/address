import type { ApprovalView } from './approval';
import type { Message, MessageAnswering } from './message';

// Live chat (agents stage 8): a viewer's open WebSocket to one agent's home, and the frames the
// home pushes on it. Nothing here is stored. A socket only receives: messages are still sent with
// `POST /messages`, so every send keeps its receipt and `clientId`.

export const liveRules = {
	/** A socket's grant: the viewer reconnects (and is checked again) at least this often. */
	leaseMs: 15 * 60 * 1000,
	socketsPerHome: 100,
	socketsPerViewer: 5,
	/** Feed changes sent inline after `ready`; more means `catchUp: false`. */
	catchUpMax: 50,
	/** The relay's pacing and its budget per turn, across fallback attempts. */
	streamFlushMs: 250,
	streamCallsPerTurn: 16,
	tokenTextMax: 2_048,
	/** History page sizes. */
	historyDefault: 50,
	historyMax: 100
} as const;

export const liveCloseCodes = {
	/** Reconnect at once. */
	leaseEnded: 4001,
	/** The viewer opened a newer socket. */
	replaced: 4002,
	/** `invalid_cursor`, `receive_only`. */
	badRequest: 4400,
	/** Sign in; do not reconnect. */
	unauthenticated: 4401,
	/** Do not reconnect. */
	notAMember: 4403,
	/** Do not reconnect. */
	notFound: 4404,
	/** Reconnect with backoff. */
	tooMany: 4429
} as const;

export type LiveCloseReason =
	| 'lease_ended'
	| 'replaced'
	| 'invalid_cursor'
	| 'receive_only'
	| 'unauthenticated'
	| 'not_a_member'
	| 'not_found'
	| 'too_many';

/** One JSON text message on the socket. Clients ignore types they do not know. */
export type LiveFrame =
	| {
			readonly type: 'ready';
			/** The feed's head now. Frames that follow continue from here. */
			readonly cursor: string;
			/** When this socket's lease ends (ISO). */
			readonly lease: string;
			/** False: more than `catchUpMax` changed since `after`; reload from GET /messages/latest. */
			readonly catchUp: boolean;
	  }
	| {
			/** A chat message stored or changed: the full `Message` (stage 7's, with `answering`). */
			readonly type: 'message';
			readonly message: Message;
			readonly cursor: string;
	  }
	| {
			/** A preview of the agent's reply to `causeId`, still being written. */
			readonly type: 'token';
			/** The turn root's id: a chat message, or a mail or delivery that is not in the feed. */
			readonly causeId: string;
			/**
			 * What the reply will carry as `Message.answering`: null for a chat root, else the mail's
			 * subject or the hook's `givenTo`. On every token frame, so a client that joins mid-turn
			 * can head the preview ("Answering your email …") before the reply exists.
			 */
			readonly answering: MessageAnswering | null;
			/** 1-based; a higher attempt replaces the preview. */
			readonly attempt: number;
			/** 0-based, per attempt. */
			readonly seq: number;
			readonly text: string;
	  }
	| {
			/** An approval created or changed: the item shape of GET /api/agents/<id>/approvals. */
			readonly type: 'approval';
			readonly approval: ApprovalView;
	  }
	| {
			/** Sent just before the server closes the socket with a 4xxx code. */
			readonly type: 'closing';
			readonly error: { readonly code: LiveCloseReason; readonly message: string };
	  };

/** The close code each reason is sent with, and the words its `closing` frame carries. */
export const liveClosings: Readonly<
	Record<LiveCloseReason, { readonly code: number; readonly message: string }>
> = {
	lease_ended: {
		code: liveCloseCodes.leaseEnded,
		message: 'This connection is due a fresh check.'
	},
	replaced: { code: liveCloseCodes.replaced, message: 'A newer connection replaced this one.' },
	invalid_cursor: {
		code: liveCloseCodes.badRequest,
		message:
			'That cursor did not come from this conversation. Start again from the latest messages.'
	},
	receive_only: {
		code: liveCloseCodes.badRequest,
		message: 'This connection only receives. Send messages with POST /messages.'
	},
	unauthenticated: { code: liveCloseCodes.unauthenticated, message: 'Sign in to continue.' },
	not_a_member: {
		code: liveCloseCodes.notAMember,
		message: 'You are no longer a member of this organisation.'
	},
	not_found: { code: liveCloseCodes.notFound, message: 'No agent with that id here.' },
	too_many: {
		code: liveCloseCodes.tooMany,
		message: 'Too many connections are open on this agent. Try again shortly.'
	}
};

/** The `closing` frame for a reason: always followed by a close with `liveClosings[reason].code`. */
export function closingFrame(reason: LiveCloseReason): Extract<LiveFrame, { type: 'closing' }> {
	return { type: 'closing', error: { code: reason, message: liveClosings[reason].message } };
}

/** Who a socket is for, as the route (which checked the session and the member row) tells the home. */
export interface LiveViewer {
	readonly organizationId: string;
	readonly viewer: `user:${string}`;
	/** Epoch ms: min(now + leaseMs, the session's expiry). */
	readonly until: number;
	readonly after: string | null;
}

/**
 * A socket's state, kept in its attachment so it survives hibernation. A contract between deploys:
 * new code must read every version still attached to an open socket for one lease after a deploy.
 */
export interface LiveAttachment {
	readonly v: 1;
	readonly viewer: `user:${string}`;
	readonly organizationId: string;
	readonly until: number;
}

/** The header the app's `live` route sets on the upgrade it forwards to the home (JSON `LiveViewer`). */
export const liveViewerHeader = 'x-live-viewer';

/** When a socket opened now may live until: one lease, or the session's own expiry if sooner. */
export function leaseUntil(now: number, sessionExpiresAt: number | null): number {
	const lease = now + liveRules.leaseMs;
	return sessionExpiresAt === null ? lease : Math.min(lease, sessionExpiresAt);
}
