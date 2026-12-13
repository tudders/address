// The wire side of the live socket (agents stage 8): the address it connects to, the socket
// itself, and how a frame is read. Plain values, so nothing here is reactive; `LiveChannel` holds
// the state.

import type { LiveFrame } from '../domain/live';

/** The part of a `WebSocket` the channel uses, so a test can stand in for one. */
export interface LiveSocket {
	onmessage: ((event: { data: unknown }) => void) | null;
	onclose: ((event: { code: number }) => void) | null;
	/** The only thing a client may send is the literal `ping` (the home answers `pong`). */
	send(data: string): void;
	close(code?: number): void;
}

/** Where to connect: the cursor to continue from, and what ended the last socket, if one did. */
export function liveAddress(
	path: string,
	query: { after: string | null; resume: number | null; gapMs: number | null }
): string {
	const search = new URLSearchParams();
	if (query.after) search.set('after', query.after);
	if (query.resume !== null) {
		search.set('resume', String(query.resume));
		search.set('gap', String(Math.max(0, query.gapMs ?? 0)));
	}
	const text = search.toString();
	return text ? `${path}?${text}` : path;
}

/**
 * A frame as parsed from the socket, with its dates made dates again. Null for anything that is not
 * a frame, which includes the `pong` that answers a `ping`; a type this client does not know is
 * passed on, and ignored by whoever listens.
 */
export function readFrame(data: unknown): LiveFrame | null {
	if (typeof data !== 'string') return null;
	try {
		const frame = JSON.parse(data) as LiveFrame | null;
		if (!frame || typeof frame !== 'object' || typeof frame.type !== 'string') return null;
		if (frame.type === 'message') {
			const { message } = frame;
			return { ...frame, message: { ...message, createdAt: new Date(message.createdAt) } };
		}
		if (frame.type === 'approval') {
			const { approval } = frame;
			return {
				...frame,
				approval: {
					...approval,
					requestedAt: new Date(approval.requestedAt),
					resolvedAt: approval.resolvedAt ? new Date(approval.resolvedAt) : null
				}
			};
		}
		return frame;
	} catch {
		return null;
	}
}

/** The browser's socket, narrowed to what the channel uses. The cookie goes with the upgrade. */
export function browserSocket(url: string): LiveSocket {
	const address = new URL(url, location.origin);
	address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
	const socket = new WebSocket(address);
	const narrowed: LiveSocket = {
		onmessage: null,
		onclose: null,
		send: (data) => socket.send(data),
		close: (code) => socket.close(code)
	};
	socket.onmessage = (event) => narrowed.onmessage?.(event);
	// An error is always followed by a close, which is what the channel acts on.
	socket.onclose = (event) => narrowed.onclose?.(event);
	return narrowed;
}
