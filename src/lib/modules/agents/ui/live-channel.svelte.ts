// One viewer's live socket to one agent's home (agents stage 8): `GET /api/agents/<id>/live`. It
// only receives. This owns the connection and nothing about the conversation: it connects from the
// cursor its owner holds, hands every frame to its listeners, and decides what a close means.
//
//   4001 (lease ended)            reconnect at once: the server wants the viewer checked again
//   4401, 4403, 4404              stop for good, and say why; the fallback poll stops too
//   4400 (bad cursor)             stop; the chat reloads its history once and asks to reconnect
//   4002 (replaced by a newer tab) stop the socket, keep the fallback poll
//   anything else (1006, 1012, 4429, …)  back off 1, 2, 4, 8, 16, then 30 s, with jitter
//
// The server says why before it closes (a `closing` frame), and the channel acts on that frame, not
// on the close that follows: a browser may report a server's close many seconds late on a socket
// the client never wrote to. For the same reason it sends one `ping` when `ready` arrives.
//
// Recovering never reloads the document: a socket is replaced, and the page stays.

import { liveCloseCodes, liveClosings, type LiveFrame } from '../domain/live';
import { browserSocket, liveAddress, readFrame, type LiveSocket } from './live-socket';

/**
 * - `idle`: not started, or stopped by its owner.
 * - `connecting`: a socket is opening, or open and not yet `ready`.
 * - `open`: `ready` arrived. Frames are being pushed; nothing needs polling.
 * - `waiting`: between attempts, backing off.
 * - `ended`: it will not reconnect by itself (`ended` says why).
 */
export type LiveStatus = 'idle' | 'connecting' | 'open' | 'waiting' | 'ended';

/** Why the channel stopped, in words for the viewer. */
export interface LiveEnd {
	readonly code: number;
	/** Null when there is nothing to tell the viewer (a newer tab took over). */
	readonly message: string | null;
	/** Whether the conversation may still be polled. False when the viewer may no longer read it. */
	readonly fallback: boolean;
}

export interface LiveListener {
	frame?(frame: LiveFrame): void;
	/** The socket closed, or never opened (`1006`). Called after the channel decided what follows. */
	closed?(code: number): void;
}

/** The wait before each reconnect; every later one waits `liveBackoffMaxMs`. Jitter adds up to a quarter. */
export const liveBackoffMs = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
export const liveBackoffMaxMs = 30_000;
const jitter = 0.25;

const endings: Readonly<Record<number, Omit<LiveEnd, 'code'>>> = {
	[liveCloseCodes.unauthenticated]: {
		message: 'You are signed out. Sign in to keep talking to this agent.',
		fallback: false
	},
	[liveCloseCodes.notAMember]: {
		message: 'You are no longer a member of this organisation.',
		fallback: false
	},
	[liveCloseCodes.notFound]: { message: 'This agent is no longer here.', fallback: false },
	[liveCloseCodes.badRequest]: {
		message: 'Live updates stopped: the conversation could not be resumed.',
		fallback: false
	},
	[liveCloseCodes.replaced]: { message: null, fallback: true }
};

export class LiveChannel {
	status = $state<LiveStatus>('idle');
	ended = $state<LiveEnd | null>(null);
	/** A socket was lost, or could not be opened, and none has been `ready` since. */
	lost = $state(false);

	readonly #path: string;
	readonly #open: (url: string) => LiveSocket;
	#listeners: LiveListener[] = [];
	#after: () => string | null = () => null;
	#socket: LiveSocket | null = null;
	#timer: ReturnType<typeof setTimeout> | null = null;
	/** Failed attempts since the last `ready`. */
	#attempts = 0;
	/** The code that ended the last socket, and when: reported on the next upgrade. */
	#lastCode: number | null = null;
	#lostAt: number | null = null;
	/** Whether the socket now open reached `ready`. */
	#ready = false;

	/** `path` is `/api/agents/<id>/live`, already resolved against the app's base. */
	constructor(options: { path: string; open?: (url: string) => LiveSocket }) {
		this.#path = options.path;
		this.#open = options.open ?? browserSocket;
	}

	on(listener: LiveListener): () => void {
		this.#listeners.push(listener);
		return () => {
			this.#listeners = this.#listeners.filter((existing) => existing !== listener);
		};
	}

	/** Connects. `after` is asked at every connect for the feed cursor to continue from. */
	start(after: () => string | null): void {
		this.#after = after;
		this.reconnect();
	}

	/** Replaces the socket now, from the owner's current cursor. Clears whatever ended the last one. */
	reconnect(): void {
		this.#detach();
		this.ended = null;
		this.#connect();
	}

	/** Drops the socket and tries again after the next backoff wait. */
	retry(): void {
		this.#detach();
		this.ended = null;
		this.lost = true;
		this.#lostAt ??= Date.now();
		this.#backOff();
	}

	/** Closes for good: the page is leaving. */
	stop(): void {
		this.#detach();
		this.#listeners = [];
		this.status = 'idle';
		this.lost = false;
	}

	#detach(): void {
		if (this.#timer !== null) clearTimeout(this.#timer);
		this.#timer = null;
		const socket = this.#socket;
		this.#socket = null;
		if (socket) {
			socket.onmessage = null;
			socket.onclose = null;
			socket.close(1000);
		}
	}

	#connect(): void {
		this.#timer = null;
		this.#ready = false;
		this.status = 'connecting';

		const address = liveAddress(this.#path, {
			after: this.#after(),
			resume: this.#lastCode,
			gapMs: this.#lostAt === null ? null : Date.now() - this.#lostAt
		});

		let socket: LiveSocket;
		try {
			socket = this.#open(address);
		} catch {
			// Refused before it began (a blocked scheme, an offline browser): the same as a failure.
			this.#closed(1006);
			return;
		}
		this.#socket = socket;
		socket.onmessage = (event) => {
			if (socket === this.#socket) this.#receive(socket, event.data);
		};
		socket.onclose = (event) => {
			if (socket !== this.#socket) return;
			this.#socket = null;
			this.#closed(event.code);
		};
	}

	#receive(socket: LiveSocket, data: unknown): void {
		const frame = readFrame(data);
		if (!frame) return;
		if (frame.type === 'ready') {
			// Only now is it open: a refused upgrade is also a socket that opens, then closes.
			this.#ready = true;
			this.#attempts = 0;
			this.#lastCode = null;
			this.#lostAt = null;
			this.lost = false;
			this.status = 'open';
			this.#ping();
		}
		for (const listener of [...this.#listeners]) listener.frame?.(frame);
		// Unless a listener replaced the socket while it was told.
		if (frame.type === 'closing' && socket === this.#socket) this.#closing(frame.error.code);
	}

	/**
	 * One `ping`, once per socket. The home's runtime answers `pong` without waking it, and
	 * `readFrame` drops the answer. A socket that has written once hears the server's close at
	 * once; one that never wrote can hear it ten seconds late.
	 */
	#ping(): void {
		try {
			this.#socket?.send('ping');
		} catch {
			// The socket is already going: its close says the rest.
		}
	}

	/**
	 * The server said it is closing, and why. That is the close: act on it now, close our end, and
	 * let the socket's own close event, whenever it comes, find nothing to do. A reason this client
	 * does not know is left to that event and its code.
	 */
	#closing(reason: string): void {
		const closing = (liveClosings as Record<string, { code: number } | undefined>)[reason];
		if (!closing) return;
		this.#detach();
		this.#closed(closing.code);
	}

	#closed(code: number): void {
		const wasReady = this.#ready;
		this.#ready = false;
		this.#lastCode = code;
		this.#lostAt ??= Date.now();

		const ending = endings[code];
		if (ending) {
			this.status = 'ended';
			this.lost = false;
			this.ended = { code, ...ending };
		} else if (code === liveCloseCodes.leaseEnded && wasReady) {
			// The lease is the server asking for a fresh check, not a fault. A socket that never got
			// as far as `ready` backs off instead, so a server that keeps refusing cannot spin us.
			this.lost = true;
			this.#connect();
		} else {
			this.lost = true;
			this.#backOff();
		}
		for (const listener of [...this.#listeners]) listener.closed?.(code);
	}

	#backOff(): void {
		const base = liveBackoffMs[this.#attempts] ?? liveBackoffMaxMs;
		this.#attempts += 1;
		this.status = 'waiting';
		this.#timer = setTimeout(() => this.#connect(), base * (1 + Math.random() * jitter));
	}
}
