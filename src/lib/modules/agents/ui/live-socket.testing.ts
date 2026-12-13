import type { LiveSocket } from './live-socket';

// For tests only: the server's end of a live socket, driven by hand.

export class FakeSocket implements LiveSocket {
	onmessage: LiveSocket['onmessage'] = null;
	onclose: LiveSocket['onclose'] = null;
	/** The code this end was closed with by the client, if it was. */
	closedWith: number | null = null;
	/** Everything the client wrote to the socket. */
	sent: string[] = [];

	constructor(readonly url: string) {}

	close(code = 1000): void {
		this.closedWith = code;
	}

	/** The query the client connected with, as an object. */
	get query(): Record<string, string> {
		return Object.fromEntries(new URL(this.url, 'https://address.example').searchParams);
	}

	send(data: string): void {
		this.sent.push(data);
	}

	/** The server sends one frame (or, given a string, that text as it is). */
	frame(frame: unknown): void {
		this.onmessage?.({ data: typeof frame === 'string' ? frame : JSON.stringify(frame) });
	}

	/** `ready`, as the home sends it first. */
	ready(options: { cursor?: string; catchUp?: boolean } = {}): void {
		this.frame({
			type: 'ready',
			cursor: options.cursor ?? 'head',
			lease: '2026-12-13T10:15:00.000Z',
			catchUp: options.catchUp ?? true
		});
	}

	/** The server says why it is about to close, as it does before every 4xxx close. */
	closing(code: string): void {
		this.frame({ type: 'closing', error: { code, message: `closing: ${code}` } });
	}

	/** The socket ends, from the server or the network. */
	drop(code: number): void {
		this.onclose?.({ code });
	}
}

/** Every socket a channel opened, oldest first. */
export function fakeSockets() {
	const opened: FakeSocket[] = [];
	return {
		opened,
		open: (url: string) => {
			const socket = new FakeSocket(url);
			opened.push(socket);
			return socket;
		},
		get last(): FakeSocket {
			return opened.at(-1)!;
		}
	};
}
