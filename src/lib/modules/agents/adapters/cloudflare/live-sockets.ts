import type { ApprovalView } from '../../domain/approval';
import {
	closingFrame,
	liveClosings,
	liveRules,
	type LiveAttachment,
	type LiveCloseReason,
	type LiveFrame,
	type LiveViewer
} from '../../domain/live';
import type { Message } from '../../domain/message';
import type { StreamChunk } from '../../ports/turn-homes';

// The live sockets of one agent's home (agents stage 8): who may hold one, what each is sent, and
// when it is closed. Everything a socket needs is in its attachment, and the set of sockets is the
// runtime's own (`ctx.getWebSockets`), so the home keeps no map of them and loses nothing when it
// hibernates. Nothing here runs SQL, arms a timer, or awaits.
//
// `AgentHome` passes its `DurableObjectState`; tests pass a stand-in (`memory-storage.testing.ts`).
// Relative imports only: `worker.js` imports the home directly.

/** The part of a hibernatable server WebSocket the home uses. */
export interface LiveSocket {
	send(message: string): void;
	close(code?: number, reason?: string): void;
	serializeAttachment(value: unknown): void;
	deserializeAttachment(): unknown;
	/** 1 while open. A socket the home closed can stay listed, closing, for a moment. */
	readonly readyState?: number;
}

/** The part of `DurableObjectState` the home's sockets need. */
export interface LiveSocketHost<Socket extends LiveSocket = LiveSocket> {
	getWebSockets(tag?: string): Socket[];
	acceptWebSocket(socket: Socket, tags?: string[]): void;
}

const openState = 1;

/** The tag a viewer's sockets carry, so they are found without reading every attachment. */
export function viewerTag(viewer: `user:${string}`): string {
	return `viewer:${viewer.slice('user:'.length)}`;
}

/** The viewer the app's route named in the upgrade's header. Null: absent or not the agreed shape. */
export function readViewer(header: string | null): LiveViewer | null {
	if (!header) return null;
	let value: unknown;
	try {
		value = JSON.parse(header);
	} catch {
		return null;
	}
	if (typeof value !== 'object' || value === null) return null;
	const { organizationId, viewer, until, after } = value as Record<string, unknown>;
	if (typeof organizationId !== 'string' || !organizationId) return null;
	if (typeof viewer !== 'string' || !viewer.startsWith('user:') || viewer.length <= 5) return null;
	if (viewer.length > 200) return null;
	if (typeof until !== 'number' || !Number.isFinite(until)) return null;
	if (after !== null && typeof after !== 'string') return null;
	return { organizationId, viewer: viewer as `user:${string}`, until, after };
}

/** A socket's attachment, when it is a version this code reads. Null: unreadable. */
export function readAttachment(socket: LiveSocket): LiveAttachment | null {
	let value: unknown;
	try {
		value = socket.deserializeAttachment();
	} catch {
		return null;
	}
	if (typeof value !== 'object' || value === null) return null;
	const attachment = value as Partial<LiveAttachment>;
	if (attachment.v !== 1 || typeof attachment.until !== 'number') return null;
	if (typeof attachment.viewer !== 'string' || typeof attachment.organizationId !== 'string') {
		return null;
	}
	return attachment as LiveAttachment;
}

const isOpen = (socket: LiveSocket) =>
	socket.readyState === undefined || socket.readyState === openState;

/** The sockets still open, of every viewer or of one tag's. */
function openSockets<Socket extends LiveSocket>(
	host: LiveSocketHost<Socket>,
	tag?: string
): Socket[] {
	return (tag === undefined ? host.getWebSockets() : host.getWebSockets(tag)).filter(isOpen);
}

/** How many live sockets are open on this home. In memory: no row, no attachment read. */
export function watching(host: LiveSocketHost): number {
	return openSockets(host).length;
}

/**
 * Says why, then closes: a `closing` frame, and a close with the reason's code. Never throws: a
 * socket already closing is left to finish.
 */
export function closeLive(socket: LiveSocket, reason: LiveCloseReason): void {
	try {
		socket.send(JSON.stringify(closingFrame(reason)));
	} catch {
		// Already closing: the close below is what matters.
	}
	try {
		socket.close(liveClosings[reason].code, reason);
	} catch {
		// Already closed.
	}
}

/** What an opening socket is told first: the feed's head, and what changed since its cursor. */
export interface LiveOpening {
	readonly head: string;
	readonly changes: readonly Message[];
	readonly complete: boolean;
}

/**
 * Accepts one viewer's socket: the home's limit, then the viewer's (their oldest socket makes room),
 * then the socket with its tag and its lease, `ready`, and the changes since its cursor. `pair`
 * makes the two ends only once the socket is to be accepted. `too_many`: the home is full, and
 * nothing was accepted. `sent` counts the `message` frames after `ready`.
 */
export function openLive<Socket extends LiveSocket, Client>(
	host: LiveSocketHost<Socket>,
	pair: () => { client: Client; server: Socket },
	viewer: LiveViewer,
	opening: LiveOpening,
	now: number
): { client: Client; sent: number } | 'too_many' {
	if (openSockets(host).length >= liveRules.socketsPerHome) return 'too_many';

	// The oldest of a viewer's sockets is the one whose lease ends first: each lease is set when
	// its socket opens. A socket whose attachment cannot be read counts as the oldest.
	const tag = viewerTag(viewer.viewer);
	const mine = openSockets(host, tag)
		.map((socket) => ({ socket, until: readAttachment(socket)?.until ?? 0 }))
		.sort((a, b) => a.until - b.until);
	while (mine.length >= liveRules.socketsPerViewer) closeLive(mine.shift()!.socket, 'replaced');

	// The route's lease is never trusted for longer than one lease from now.
	const until = Math.min(viewer.until, now + liveRules.leaseMs);
	const { client, server } = pair();
	host.acceptWebSocket(server, [tag]);
	const attachment: LiveAttachment = {
		v: 1,
		viewer: viewer.viewer,
		organizationId: viewer.organizationId,
		until
	};
	server.serializeAttachment(attachment);

	const ready: LiveFrame = {
		type: 'ready',
		cursor: opening.head,
		lease: new Date(until).toISOString(),
		catchUp: opening.complete
	};
	server.send(JSON.stringify(ready));
	const changes = opening.complete ? opening.changes : [];
	for (const message of changes) server.send(JSON.stringify(messageFrame(message)));
	return { client, sent: changes.length };
}

export function messageFrame(message: Message): LiveFrame {
	return { type: 'message', message, cursor: message.cursor };
}

export function approvalFrame(approval: ApprovalView): LiveFrame {
	return { type: 'approval', approval };
}

/** A relay chunk as its frame. The text is cut to what a frame may carry. */
export function tokenFrame(chunk: StreamChunk): LiveFrame {
	return {
		type: 'token',
		causeId: chunk.causeId,
		answering: chunk.answering ?? null,
		attempt: chunk.attempt,
		seq: chunk.seq,
		text: chunk.text.slice(0, liveRules.tokenTextMax)
	};
}

/**
 * Sends frames, in order, to every open socket whose lease has not ended, and answers how many it
 * sent to. A socket past its lease (or whose attachment this code cannot read) is closed
 * `lease_ended` instead of being sent to: its client reconnects, is checked again, and catches up
 * from its cursor. No frames sends nothing and closes nothing.
 */
export function broadcast(host: LiveSocketHost, frames: readonly LiveFrame[], now: number): number {
	if (frames.length === 0) return 0;
	const sockets = openSockets(host);
	if (sockets.length === 0) return 0;
	const texts = frames.map((frame) => JSON.stringify(frame));
	let sent = 0;
	for (const socket of sockets) {
		const attachment = readAttachment(socket);
		if (!attachment || attachment.until <= now) {
			closeLive(socket, 'lease_ended');
			continue;
		}
		try {
			for (const text of texts) socket.send(text);
			sent++;
		} catch {
			// The socket closed under us. Its client reconnects and catches up from its cursor.
		}
	}
	return sent;
}

/** Closes every socket of a viewer who is no longer a member. Answers how many it closed. */
export function dropViewer(host: LiveSocketHost, viewer: `user:${string}`): number {
	const sockets = openSockets(host, viewerTag(viewer));
	for (const socket of sockets) closeLive(socket, 'not_a_member');
	return sockets.length;
}

/** A refusal of an upgrade, as the JSON the app's route turns into an accepted-and-closed socket. */
export function liveRefusal(
	status: number,
	code: LiveCloseReason | 'unowned' | 'invalid_request' | 'upgrade_required',
	message?: string
): Response {
	const words =
		message ??
		(code in liveClosings ? liveClosings[code as LiveCloseReason].message : 'Not a live upgrade.');
	return new Response(JSON.stringify({ error: { code, message: words } }), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

/** The header on an accepted upgrade that counts the `message` frames sent after `ready`. */
export const liveCatchUpHeader = 'x-live-catch-up';
