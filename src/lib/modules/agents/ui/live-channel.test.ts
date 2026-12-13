import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LiveFrame } from '../domain/live';
import { LiveChannel, liveBackoffMaxMs, liveBackoffMs } from './live-channel.svelte';
import { readFrame } from './live-socket';
import { fakeSockets } from './live-socket.testing';

// One viewer's socket to an agent's home (stage 8): when it connects, what it reports, and what
// each close means. The socket is a stand-in driven by hand; time is the test's.

const path = '/api/agents/01m9dg51rbfpnpkgmptc3wxkxv/live';

function world(cursor: string | null = 'head-1') {
	const sockets = fakeSockets();
	const channel = new LiveChannel({ path, open: sockets.open });
	const state = { cursor };
	const frames: LiveFrame[] = [];
	const closes: number[] = [];
	channel.on({ frame: (frame) => frames.push(frame), closed: (code) => closes.push(code) });
	return {
		channel,
		sockets,
		state,
		frames,
		closes,
		start: () => channel.start(() => state.cursor)
	};
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-12-13T10:00:00Z'));
	// No jitter unless a test asks for it.
	vi.spyOn(Math, 'random').mockReturnValue(0);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('connecting', () => {
	it('connects from the cursor its owner holds, and reports nothing about a socket it never had', () => {
		const { channel, sockets, start } = world('head-1');

		start();

		expect(sockets.opened).toHaveLength(1);
		expect(sockets.last.url.startsWith(`${path}?`)).toBe(true);
		expect(sockets.last.query).toEqual({ after: 'head-1' });
		expect(channel.status).toBe('connecting');
	});

	it('is open only once `ready` arrives', () => {
		const { channel, sockets, frames, start } = world();
		start();

		sockets.last.ready({ cursor: 'head-1' });

		expect(channel.status).toBe('open');
		expect(channel.lost).toBe(false);
		expect(frames).toEqual([
			{ type: 'ready', cursor: 'head-1', lease: '2026-12-13T10:15:00.000Z', catchUp: true }
		]);
	});

	it('connects with no `after` when its owner holds no cursor', () => {
		const { sockets, start } = world(null);

		start();

		expect(sockets.last.url).toBe(path);
	});

	it('hands every frame on, and ignores what is not a frame', () => {
		const { sockets, frames, start } = world();
		start();
		sockets.last.ready();

		sockets.last.frame('not json');
		sockets.last.frame({ no: 'type' });
		sockets.last.frame({ type: 'notification', title: 'a type from the future' });

		expect(frames.map((frame) => frame.type)).toEqual(['ready', 'notification']);
	});

	it('stops for good when its owner leaves', () => {
		const { channel, sockets, start } = world();
		start();
		const socket = sockets.last;
		socket.ready();

		channel.stop();
		socket.drop(1006);
		vi.advanceTimersByTime(60_000);

		expect(socket.closedWith).toBe(1000);
		expect(channel.status).toBe('idle');
		expect(sockets.opened).toHaveLength(1);
	});
});

describe('the one ping', () => {
	it('sends `ping` once when `ready` arrives, and never before', () => {
		const { sockets, start } = world();
		start();
		expect(sockets.last.sent).toEqual([]);

		sockets.last.ready();
		sockets.last.frame({ type: 'message', cursor: 'c-1', message: { id: 'm-1', createdAt: 0 } });

		expect(sockets.last.sent).toEqual(['ping']);
	});

	it('pings each new socket once', () => {
		const { sockets, start } = world();
		start();
		sockets.last.ready();
		sockets.last.drop(1006);
		vi.advanceTimersByTime(1000);

		sockets.last.ready();

		expect(sockets.opened.map((socket) => socket.sent)).toEqual([['ping'], ['ping']]);
	});

	it('ignores the `pong` that answers it: not a frame, and not a fault', () => {
		const { channel, sockets, frames, closes, start } = world();
		start();
		sockets.last.ready();

		sockets.last.frame('pong');

		expect(frames.map((frame) => frame.type)).toEqual(['ready']);
		expect(channel.status).toBe('open');
		expect(closes).toEqual([]);
		expect(sockets.last.closedWith).toBeNull();
	});

	it('carries on when the ping cannot be sent', () => {
		const { channel, sockets, frames, start } = world();
		start();
		sockets.last.send = () => {
			throw new Error('the socket is closing');
		};

		sockets.last.ready();

		expect(channel.status).toBe('open');
		expect(frames).toHaveLength(1);
	});
});

describe('a `closing` frame is the close', () => {
	it('reconnects at once on `lease_ended`, without waiting for the close event', () => {
		const { channel, sockets, state, closes, frames, start } = world('head-1');
		start();
		const old = sockets.last;
		old.ready();
		state.cursor = 'cursor-4';

		old.closing('lease_ended');

		expect(sockets.opened).toHaveLength(2);
		expect(old.closedWith).toBe(1000);
		expect(channel.status).toBe('connecting');
		expect(sockets.last.query).toEqual({ after: 'cursor-4', resume: '4001', gap: '0' });
		expect(closes).toEqual([4001]);
		// Listeners still see the frame, before the close it stands for.
		expect(frames.map((frame) => frame.type)).toEqual(['ready', 'closing']);
	});

	it('does nothing more when the close event for that socket arrives late', () => {
		const { channel, sockets, closes, start } = world();
		start();
		const old = sockets.last;
		old.ready();
		old.closing('lease_ended');
		sockets.last.ready();

		// Ten seconds later, the browser reports the close of the socket already replaced.
		vi.advanceTimersByTime(10_000);
		old.drop(4001);

		expect(sockets.opened).toHaveLength(2);
		expect(channel.status).toBe('open');
		expect(closes).toEqual([4001]);
	});

	it.each([
		['not_a_member', 4403, 'You are no longer a member of this organisation.'],
		['unauthenticated', 4401, 'You are signed out. Sign in to keep talking to this agent.'],
		['not_found', 4404, 'This agent is no longer here.']
	])('stops at once on `%s`, and only once', (reason, code, message) => {
		const { channel, sockets, closes, start } = world();
		start();
		const socket = sockets.last;
		socket.ready();

		socket.closing(reason);

		expect(channel.status).toBe('ended');
		expect(channel.ended).toEqual({ code, message, fallback: false });
		expect(socket.closedWith).toBe(1000);

		socket.drop(code);
		vi.advanceTimersByTime(10 * 60_000);
		expect(closes).toEqual([code]);
		expect(sockets.opened).toHaveLength(1);
	});

	it('stops the socket and keeps the fallback on `replaced`', () => {
		const { channel, sockets, closes, start } = world();
		start();
		sockets.last.ready();

		sockets.last.closing('replaced');
		sockets.last.drop(4002);

		expect(channel.ended).toEqual({ code: 4002, message: null, fallback: true });
		expect(closes).toEqual([4002]);
		expect(sockets.opened).toHaveLength(1);
	});

	it('acts on a refusal the same way: `closing` on a socket that never was `ready`', () => {
		const { channel, sockets, start } = world();
		start();

		sockets.last.closing('invalid_cursor');
		expect(channel.ended).toMatchObject({ code: 4400, fallback: false });

		start();
		sockets.last.closing('too_many');
		expect(channel.status).toBe('waiting');
		sockets.last.drop(4429);
		vi.advanceTimersByTime(1000);
		// One wait, one new socket: the late close did not start a second backoff.
		expect(sockets.opened).toHaveLength(3);
	});

	it('leaves a reason it does not know to the close event and its code', () => {
		const { channel, sockets, closes, start } = world();
		start();
		sockets.last.ready();

		sockets.last.closing('a_reason_from_the_future');
		expect(channel.status).toBe('open');
		expect(sockets.last.closedWith).toBeNull();

		sockets.last.drop(4403);
		expect(channel.ended).toMatchObject({ code: 4403 });
		expect(closes).toEqual([4403]);
	});
});

describe('frames', () => {
	it('makes the dates of a message and an approval dates again', () => {
		const message = readFrame(
			JSON.stringify({
				type: 'message',
				cursor: 'c-1',
				message: { id: 'm-1', createdAt: '2026-12-13T10:00:00.000Z', answering: null }
			})
		);
		const approval = readFrame(
			JSON.stringify({
				type: 'approval',
				approval: { id: 'a-1', requestedAt: '2026-12-13T10:00:00.000Z', resolvedAt: null }
			})
		);

		expect(message).toMatchObject({ message: { createdAt: new Date('2026-12-13T10:00:00Z') } });
		expect(approval).toMatchObject({
			approval: { requestedAt: new Date('2026-12-13T10:00:00Z'), resolvedAt: null }
		});
	});

	it('reads nothing from a binary message, a broken one, or a frame missing its parts', () => {
		expect(readFrame(new ArrayBuffer(4))).toBeNull();
		expect(readFrame('{')).toBeNull();
		expect(readFrame('null')).toBeNull();
		expect(readFrame(JSON.stringify({ type: 'message' }))).toBeNull();
	});
});

describe('reconnecting', () => {
	it('backs off 1, 2, 4, 8, 16, then 30 seconds, and keeps trying', () => {
		const { channel, sockets, start } = world();
		start();

		const waits = [...liveBackoffMs, liveBackoffMaxMs, liveBackoffMaxMs];
		expect(waits).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
		for (const [attempt, wait] of waits.entries()) {
			sockets.last.drop(1006);
			expect(channel.status).toBe('waiting');
			expect(channel.lost).toBe(true);

			// Not a moment sooner.
			vi.advanceTimersByTime(wait - 1);
			expect(sockets.opened).toHaveLength(attempt + 1);
			vi.advanceTimersByTime(1);
			expect(sockets.opened).toHaveLength(attempt + 2);
			expect(channel.status).toBe('connecting');
		}
	});

	it('adds jitter, never takes it away: at least the wait, at most a quarter more', () => {
		vi.mocked(Math.random).mockReturnValue(1);
		const { sockets, start } = world();
		start();

		sockets.last.drop(1006);
		vi.advanceTimersByTime(1249);
		expect(sockets.opened).toHaveLength(1);
		vi.advanceTimersByTime(1);
		expect(sockets.opened).toHaveLength(2);
	});

	it('starts the backoff again after a socket that reached `ready`', () => {
		const { sockets, start } = world();
		start();
		for (const wait of [1000, 2000, 4000]) {
			sockets.last.drop(1006);
			vi.advanceTimersByTime(wait);
		}
		sockets.last.ready();

		sockets.last.drop(1006);
		vi.advanceTimersByTime(1000);

		expect(sockets.opened).toHaveLength(5);
	});

	it('reports what ended the last socket and how long it went without one', () => {
		const { sockets, state, start } = world('head-1');
		start();
		sockets.last.ready();
		state.cursor = 'cursor-9';

		sockets.last.drop(1012);
		vi.advanceTimersByTime(1000);

		expect(sockets.last.query).toEqual({ after: 'cursor-9', resume: '1012', gap: '1000' });
	});

	it('measures the gap from when the socket was lost, across failed attempts', () => {
		const { sockets, start } = world();
		start();
		sockets.last.ready();

		sockets.last.drop(1006);
		vi.advanceTimersByTime(1000);
		sockets.last.drop(1006);
		vi.advanceTimersByTime(2000);

		expect(sockets.last.query).toMatchObject({ resume: '1006', gap: '3000' });
	});

	it('reports nothing once a socket is `ready` again', () => {
		const { channel, sockets, start } = world('head-1');
		start();
		sockets.last.drop(1006);
		vi.advanceTimersByTime(1000);
		sockets.last.ready();

		channel.reconnect();

		expect(sockets.last.query).toEqual({ after: 'head-1' });
	});

	it('treats a socket that cannot even be made as one more failure', () => {
		const sockets = fakeSockets();
		let refuse = true;
		const channel = new LiveChannel({
			path,
			open: (url) => {
				if (refuse) throw new Error('blocked');
				return sockets.open(url);
			}
		});

		channel.start(() => 'head-1');
		expect(channel.status).toBe('waiting');
		refuse = false;
		vi.advanceTimersByTime(1000);

		expect(sockets.last.query).toMatchObject({ resume: '1006' });
	});

	it('backs off on a handshake the server refused as plain HTTP (403, 426, 503): a 1006 here', () => {
		const { channel, sockets, start } = world();
		start();

		// A browser tells a page nothing of a failed handshake but a close, code 1006.
		sockets.last.drop(1006);

		expect(channel.status).toBe('waiting');
		expect(channel.ended).toBeNull();
		expect(sockets.last.sent).toEqual([]);
	});

	it('backs off when the home is full (4429)', () => {
		const { channel, sockets, start } = world();
		start();

		sockets.last.drop(4429);

		expect(channel.status).toBe('waiting');
		expect(channel.ended).toBeNull();
		vi.advanceTimersByTime(1000);
		expect(sockets.opened).toHaveLength(2);
	});
});

describe('a lease that ended (4001)', () => {
	it('reconnects at once, from the latest cursor', () => {
		const { channel, sockets, state, closes, start } = world('head-1');
		start();
		sockets.last.ready();
		state.cursor = 'cursor-4';

		sockets.last.drop(4001);

		// No timer: the next socket is already opening.
		expect(sockets.opened).toHaveLength(2);
		expect(channel.status).toBe('connecting');
		expect(sockets.last.query).toEqual({ after: 'cursor-4', resume: '4001', gap: '0' });
		expect(closes).toEqual([4001]);
	});

	it('backs off instead when the socket never got as far as `ready`', () => {
		const { channel, sockets, start } = world();
		start();

		sockets.last.drop(4001);

		expect(sockets.opened).toHaveLength(1);
		expect(channel.status).toBe('waiting');
	});
});

describe('closes that end it', () => {
	it.each([
		[4401, 'You are signed out. Sign in to keep talking to this agent.'],
		[4403, 'You are no longer a member of this organisation.'],
		[4404, 'This agent is no longer here.']
	])('stops on %i, says why, and never reconnects', (code, message) => {
		const { channel, sockets, closes, start } = world();
		start();
		sockets.last.ready();

		sockets.last.drop(code);
		vi.advanceTimersByTime(10 * 60_000);

		expect(channel.status).toBe('ended');
		expect(channel.ended).toEqual({ code, message, fallback: false });
		expect(channel.lost).toBe(false);
		expect(sockets.opened).toHaveLength(1);
		expect(closes).toEqual([code]);
	});

	it('stops on a refused upgrade too: a socket that opens only to be closed', () => {
		const { channel, sockets, start } = world();
		start();

		sockets.last.frame({
			type: 'closing',
			error: { code: 'unauthenticated', message: 'Sign in to continue.' }
		});
		sockets.last.drop(4401);

		expect(channel.ended).toMatchObject({ code: 4401, fallback: false });
	});

	it('stops on 4400 until its owner has something better to connect from', () => {
		const { channel, sockets, state, start } = world('garbage');
		start();

		sockets.last.drop(4400);
		vi.advanceTimersByTime(60_000);
		expect(channel.ended).toMatchObject({ code: 4400, fallback: false });
		expect(sockets.opened).toHaveLength(1);

		state.cursor = 'head-2';
		channel.reconnect();

		expect(channel.ended).toBeNull();
		expect(sockets.last.query).toEqual({ after: 'head-2', resume: '4400', gap: '60000' });
	});

	it('stops the socket, not the conversation, when a newer tab replaced it (4002)', () => {
		const { channel, sockets, start } = world();
		start();
		sockets.last.ready();

		sockets.last.drop(4002);
		vi.advanceTimersByTime(10 * 60_000);

		expect(channel.ended).toEqual({ code: 4002, message: null, fallback: true });
		// Reconnecting would close another of the viewer's tabs in turn.
		expect(sockets.opened).toHaveLength(1);
	});
});

describe('replacing the socket', () => {
	it('ignores whatever the old socket still says', () => {
		const { channel, sockets, frames, start } = world();
		start();
		const old = sockets.last;
		old.ready();

		channel.reconnect();
		old.frame({ type: 'token', causeId: 'm-1', answering: null, attempt: 1, seq: 0, text: 'late' });
		old.drop(1006);

		expect(old.closedWith).toBe(1000);
		expect(frames.map((frame) => frame.type)).toEqual(['ready']);
		expect(channel.status).toBe('connecting');
		expect(sockets.opened).toHaveLength(2);
	});

	it('`retry` drops the socket and comes back after the next wait', () => {
		const { channel, sockets, start } = world();
		start();
		sockets.last.ready();

		channel.retry();

		expect(sockets.last.closedWith).toBe(1000);
		expect(channel.status).toBe('waiting');
		expect(channel.lost).toBe(true);
		vi.advanceTimersByTime(1000);
		expect(sockets.opened).toHaveLength(2);
	});
});
