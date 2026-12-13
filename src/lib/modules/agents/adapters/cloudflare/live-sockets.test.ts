import { beforeEach, describe, expect, it } from 'vitest';

import { liveRules, type LiveFrame, type LiveViewer } from '../../domain/live';
import { AgentStore } from './agent-store';
import { deliverOutbox } from './deliver-outbox';
import {
	approvalFrame,
	broadcast,
	closeLive,
	dropViewer,
	liveRefusal,
	messageFrame,
	openLive,
	readAttachment,
	readViewer,
	tokenFrame,
	viewerTag,
	watching,
	type LiveOpening
} from './live-sockets';
import { memorySockets, memoryStorage, type FakeSocket } from './memory-storage.testing';

// The home's live sockets (agents stage 8), against a stand-in for the set of hibernatable sockets
// a Durable Object holds: who gets one, what each is sent and in what order, and when one is closed
// instead. Nothing here runs SQL; the last block joins it to the store's publish queue, as
// `AgentHome` does.

const now = Date.UTC(2026, 11, 13, 10);
const sam = 'user:sam' as const;
const ana = 'user:ana' as const;

const viewer = (who: `user:${string}` = sam, overrides: Partial<LiveViewer> = {}): LiveViewer => ({
	organizationId: 'org-a',
	viewer: who,
	until: now + liveRules.leaseMs,
	after: null,
	...overrides
});

const nothingNew: LiveOpening = { head: 'head-cursor', changes: [], complete: true };

let host: ReturnType<typeof memorySockets>;

beforeEach(() => {
	host = memorySockets();
});

/** Opens one socket as `AgentHome.fetch` does, and answers its server side. */
function open(
	who: `user:${string}` = sam,
	options: { at?: number; opening?: LiveOpening; until?: number } = {}
): FakeSocket {
	const at = options.at ?? now;
	const server = host.socket();
	const opened = openLive(
		host,
		() => ({ client: 'client', server }),
		viewer(who, { until: options.until ?? at + liveRules.leaseMs }),
		options.opening ?? nothingNew,
		at
	);
	if (opened === 'too_many') throw new Error('expected the socket to be accepted');
	return server;
}

const types = (socket: FakeSocket) => socket.frames.map((frame) => frame.type);
const token = (text: string, seq = 0): LiveFrame =>
	tokenFrame({ causeId: 'm-1', answering: null, attempt: 1, seq, text });

describe('opening a live socket', () => {
	it('accepts it for its viewer, with its lease in the attachment, and says `ready` first', () => {
		const server = host.socket();
		const opened = openLive(
			host,
			() => ({ client: 'the-client', server }),
			viewer(),
			nothingNew,
			now
		);

		expect(opened).toEqual({ client: 'the-client', sent: 0 });
		expect(host.accepted).toEqual([server]);
		expect(server.tags).toEqual(['viewer:sam']);
		expect(readAttachment(server)).toEqual({
			v: 1,
			viewer: 'user:sam',
			organizationId: 'org-a',
			until: now + 15 * 60_000
		});
		expect(server.frames).toEqual([
			{
				type: 'ready',
				cursor: 'head-cursor',
				lease: new Date(now + 15 * 60_000).toISOString(),
				catchUp: true
			}
		]);
		expect(watching(host)).toBe(1);
	});

	it('ends the lease with the session when that is sooner, and never later than one lease', () => {
		const short = open(sam, { until: now + 60_000 });
		expect(readAttachment(short)?.until).toBe(now + 60_000);
		const long = open(ana, { until: now + 24 * 3_600_000 });
		expect(readAttachment(long)?.until).toBe(now + liveRules.leaseMs);
	});

	it('sends what changed since the cursor after `ready`, in feed order', async () => {
		const store = new AgentStore(memoryStorage());
		await store.birth(birth);
		const first = await post(store, 'First', 1);
		await store.settle(first.id, { kind: 'answered', body: 'Reply' }, new Date(now));
		const opening = store.catchUp(first.cursor);
		if (!opening || opening === 'invalid_cursor') throw new Error('expected a catch-up');

		const server = host.socket();
		const opened = openLive(host, () => ({ client: 1, server }), viewer(), opening, now);

		expect(opened).toMatchObject({ sent: 2 });
		expect(types(server)).toEqual(['ready', 'message', 'message']);
		const [ready, root, reply] = server.frames;
		expect(ready).toMatchObject({ cursor: opening.head, catchUp: true });
		expect(root).toMatchObject({ message: { id: first.id, status: 'answered' } });
		expect(reply).toMatchObject({ message: { body: 'Reply', causeId: first.id } });
		// Each message frame carries its own cursor, and the last is the head.
		expect(reply.type === 'message' && reply.cursor).toBe(opening.head);
	});

	it('tells a client too far behind to reload, and sends it no changes', () => {
		const server = open(sam, { opening: { head: 'h', changes: [], complete: false } });
		expect(server.frames).toEqual([expect.objectContaining({ type: 'ready', catchUp: false })]);
	});

	it("closes a viewer's oldest socket when they open a sixth", () => {
		const mine = [0, 1, 2, 3, 4].map((minute) => open(sam, { at: now + minute * 60_000 }));
		const other = open(ana);

		const sixth = open(sam, { at: now + 6 * 60_000 });

		expect(mine[0].closed).toEqual({ code: 4002, reason: 'replaced' });
		expect(mine[0].frames.at(-1)).toEqual({
			type: 'closing',
			error: { code: 'replaced', message: 'A newer connection replaced this one.' }
		});
		expect(mine.slice(1).map((socket) => socket.closed)).toEqual([null, null, null, null]);
		expect(other.closed).toBeNull();
		expect(sixth.closed).toBeNull();
		expect(host.getWebSockets(viewerTag(sam))).toHaveLength(liveRules.socketsPerViewer);
	});

	it('refuses the 101st socket on a home, accepting nothing', () => {
		for (let i = 0; i < liveRules.socketsPerHome; i++) open(`user:member-${i}`);
		let made = 0;
		const refused = openLive(
			host,
			() => {
				made++;
				return { client: 1, server: host.socket() };
			},
			viewer('user:one-more'),
			nothingNew,
			now
		);
		expect(refused).toBe('too_many');
		expect(made).toBe(0);
		expect(host.accepted).toHaveLength(liveRules.socketsPerHome);
		expect(host.accepted.every((socket) => socket.closed === null)).toBe(true);
	});
});

describe('sending frames', () => {
	it('sends every frame to every socket, in the same order', () => {
		const sockets = [open(sam), open(ana), open(sam)];
		const frames = [token('Creating', 0), token(' the forum', 1)];

		expect(broadcast(host, frames, now + 1000)).toBe(3);

		for (const socket of sockets) expect(socket.frames.slice(1)).toEqual(frames);
	});

	it('closes a socket past its lease instead of sending to it', () => {
		const old = open(sam, { at: now });
		const fresh = open(ana, { at: now + 10 * 60_000 });
		const later = now + liveRules.leaseMs;

		expect(broadcast(host, [token('Hello')], later)).toBe(1);

		expect(old.closed).toEqual({ code: 4001, reason: 'lease_ended' });
		expect(types(old)).toEqual(['ready', 'closing']);
		expect(old.frames.at(-1)).toMatchObject({ error: { code: 'lease_ended' } });
		expect(types(fresh)).toEqual(['ready', 'token']);
		expect(fresh.closed).toBeNull();
	});

	it('sends an idle socket past its lease nothing, and leaves it until a frame is due', () => {
		const idle = open(sam);
		expect(broadcast(host, [], now + 10 * liveRules.leaseMs)).toBe(0);
		expect(idle.closed).toBeNull();
		expect(types(idle)).toEqual(['ready']);
	});

	it('closes a socket whose attachment it cannot read', () => {
		const socket = open(sam);
		socket.serializeAttachment({ v: 99, viewer: sam });
		expect(broadcast(host, [token('Hello')], now)).toBe(0);
		expect(socket.closed).toEqual({ code: 4001, reason: 'lease_ended' });
	});

	it('skips a socket that is closing, and one whose send fails, without failing the rest', () => {
		host = memorySockets({ linger: true });
		const closing = open(sam);
		const broken = open(ana);
		const fine = open('user:bo');
		closeLive(closing, 'replaced');
		broken.send = () => {
			throw new TypeError('The socket is closed.');
		};

		expect(host.getWebSockets()).toHaveLength(3);
		expect(broadcast(host, [token('Hello')], now)).toBe(1);
		expect(types(fine)).toEqual(['ready', 'token']);
		expect(types(closing)).toEqual(['ready', 'closing']);
		expect(watching(host)).toBe(2);
	});

	it('reaches nobody when no socket is open', () => {
		expect(watching(host)).toBe(0);
		expect(broadcast(host, [token('Hello')], now)).toBe(0);
	});

	it('cuts a token to what a frame may carry, and keeps what it answers', () => {
		const answering = { channel: 'email' as const, label: 'Seed Swap ideas' };
		const frame = tokenFrame({
			causeId: 'mail-1',
			answering,
			attempt: 2,
			seq: 3,
			text: 'x'.repeat(5000)
		});
		expect(frame).toMatchObject({
			type: 'token',
			causeId: 'mail-1',
			answering,
			attempt: 2,
			seq: 3
		});
		expect(frame.type === 'token' && frame.text).toHaveLength(liveRules.tokenTextMax);
		expect(token('Hi')).toEqual({
			type: 'token',
			causeId: 'm-1',
			answering: null,
			attempt: 1,
			seq: 0,
			text: 'Hi'
		});
	});
});

describe('losing membership', () => {
	it("closes every socket of that viewer at once, and nobody else's", () => {
		const hers = [open(ana), open(ana)];
		const his = open(sam);

		expect(dropViewer(host, ana)).toBe(2);

		for (const socket of hers) {
			expect(socket.closed).toEqual({ code: 4403, reason: 'not_a_member' });
			expect(socket.frames.at(-1)).toEqual({
				type: 'closing',
				error: {
					code: 'not_a_member',
					message: 'You are no longer a member of this organisation.'
				}
			});
		}
		expect(his.closed).toBeNull();

		// Nothing further reaches her; he still gets every frame.
		expect(broadcast(host, [token('Hello')], now)).toBe(1);
		expect(hers.map(types)).toEqual([
			['ready', 'closing'],
			['ready', 'closing']
		]);
		expect(types(his)).toEqual(['ready', 'token']);
	});

	it('closes nothing for a viewer with no socket, or a home with none', () => {
		open(sam);
		expect(dropViewer(host, ana)).toBe(0);
		expect(dropViewer(memorySockets(), ana)).toBe(0);
	});

	it('does not mistake one viewer for another whose id starts the same', () => {
		const sam2 = open('user:sam2');
		expect(dropViewer(host, sam)).toBe(0);
		expect(sam2.closed).toBeNull();
	});
});

describe('a socket that only listens', () => {
	it('is closed `receive_only` when its client sends anything', () => {
		const socket = open(sam);
		closeLive(socket, 'receive_only');
		expect(socket.closed).toEqual({ code: 4400, reason: 'receive_only' });
		expect(socket.frames.at(-1)).toMatchObject({
			type: 'closing',
			error: { code: 'receive_only' }
		});
	});

	it('is closed once, however often it is asked', () => {
		const socket = open(sam);
		closeLive(socket, 'not_a_member');
		expect(() => closeLive(socket, 'lease_ended')).not.toThrow();
		expect(socket.closed).toEqual({ code: 4403, reason: 'not_a_member' });
	});
});

describe('the upgrade the route forwards', () => {
	it('names its viewer in a header, and nothing else is trusted', () => {
		const sent = viewer(sam, { after: 'bTEuYWdlbnQ' });
		expect(readViewer(JSON.stringify(sent))).toEqual(sent);
		expect(readViewer(JSON.stringify({ ...sent, extra: 1 }))).toEqual(sent);
		for (const bad of [
			null,
			'',
			'not json',
			'null',
			'"user:sam"',
			JSON.stringify({ ...sent, organizationId: '' }),
			JSON.stringify({ ...sent, viewer: 'person:sam@example.com' }),
			JSON.stringify({ ...sent, viewer: 'user:' }),
			JSON.stringify({ ...sent, until: 'soon' }),
			JSON.stringify({ ...sent, after: 12 }),
			JSON.stringify({ organizationId: 'org-a', viewer: sam, until: now })
		]) {
			expect(readViewer(bad), String(bad)).toBeNull();
		}
	});

	it('refuses in JSON, with the code its socket would be closed with', async () => {
		const refused = liveRefusal(400, 'invalid_cursor');
		expect(refused.status).toBe(400);
		expect(await refused.json()).toEqual({
			error: {
				code: 'invalid_cursor',
				message:
					'That cursor did not come from this conversation. Start again from the latest messages.'
			}
		});
		expect(await liveRefusal(429, 'too_many').json()).toMatchObject({
			error: { code: 'too_many' }
		});
	});
});

// --- with the store, as AgentHome joins them -------------------------------------------------------

const birth = {
	agentId: 'agent-scout-0001',
	name: 'Scout',
	purpose: 'Find forums',
	owner: { organizationId: 'org-a', bornBy: sam, jurisdiction: null },
	actor: sam,
	bornAt: new Date(now - 3_600_000),
	ownerAddress: {
		id: 'addr-owner',
		localPart: 'scout.0000000000000000',
		givenTo: sam,
		label: 'Owner',
		policy: { accept: 'anyone' as const },
		until: null,
		actor: sam,
		at: new Date(now - 3_600_000)
	}
};

async function post(store: AgentStore, body: string, minute: number, author: string = sam) {
	const posted = await store.post({
		draft: { body, clientId: `c-${minute}` },
		author,
		trust: 'instruction',
		at: new Date(now + minute * 60_000)
	});
	if (!posted || posted === 'conflict') throw new Error('expected a stored message');
	return posted.message;
}

describe('publishing to sockets, as the home does after each call that writes', () => {
	let store: AgentStore;
	let storage: ReturnType<typeof memoryStorage>;

	/** `AgentHome.publish`. */
	const publish = (at = now) => {
		const { messages, approvals } = store.takePublished();
		return broadcast(host, [...messages.map(messageFrame), ...approvals.map(approvalFrame)], at);
	};

	beforeEach(async () => {
		storage = memoryStorage();
		store = new AgentStore(storage, undefined, () => '3f2a8c4e-1b2d-4e5f-8a9b-0c1d2e3f4a5b');
		await store.birth(birth);
	});

	it('shows two viewers the same frames in the same order, the sender included', async () => {
		const his = open(sam);
		const hers = open(ana);

		const message = await post(store, 'What can you do?', 1);
		publish();
		await deliverOutbox(store, {
			directory: { project: async () => {} },
			turns: { begin: async () => null, act: async () => {} },
			now: () => new Date(now + 61_000)
		});
		publish();
		broadcast(host, [token('I can'), token(' create forums.', 1)], now);
		await store.settle(message.id, { kind: 'answered', body: 'I can create forums.' }, new Date());
		publish();

		expect(his.frames).toEqual(hers.frames);
		expect(
			his.frames.map((frame) =>
				frame.type === 'message' ? `${frame.message.author} ${frame.message.status}` : frame.type
			)
		).toEqual([
			'ready',
			'user:sam delivered',
			'user:sam thinking',
			'token',
			'token',
			'user:sam answered',
			'agent:agent-scout-0001 delivered'
		]);
		// A client keeps the cursor of the last message frame, and is then at the head.
		const last = his.frames.at(-1);
		expect(store.catchUp(last?.type === 'message' ? last.cursor : null)).toMatchObject({
			changes: []
		});
	});

	it('frames a message as its route would answer it, and writes nothing to do so', async () => {
		const socket = open(sam);
		const message = await post(store, 'Hello', 1);
		const written = store.rowsWritten;
		const statements = storage.statements.length;

		publish();

		expect(socket.frames.at(-1)).toEqual(JSON.parse(JSON.stringify(messageFrame(message))));
		expect(socket.frames.at(-1)).toMatchObject({
			type: 'message',
			cursor: message.cursor,
			message: { id: message.id, answering: null, createdAt: message.createdAt.toISOString() }
		});
		expect(store.rowsWritten).toBe(written);
		expect(storage.statements.length).toBe(statements);
	});

	it('pushes an approval to every viewer when a turn waits, and again when it is decided', async () => {
		const admin = open(sam);
		const member = open(ana);
		const message = await post(store, 'Create a public forum called Open Day', 1, ana);
		publish();
		const proposed = await store.propose(
			message.id,
			[{ tool: 'create_forum', title: 'Open Day', visibility: 'public' }],
			false,
			new Date(now + 120_000)
		);
		publish();

		expect(types(admin)).toEqual(['ready', 'message', 'message', 'message', 'approval']);
		expect(member.frames).toEqual(admin.frames);
		expect(admin.frames.at(-1)).toMatchObject({
			type: 'approval',
			approval: { status: 'pending', reason: 'public', action: { initiator: ana } }
		});

		store.resolveApproval(proposed!.approval!.id, {
			decision: 'grant',
			actor: sam,
			at: new Date(now + 180_000)
		});
		publish();
		for (const socket of [admin, member]) {
			expect(socket.frames.at(-1)).toMatchObject({
				type: 'approval',
				approval: { id: proposed!.approval!.id, status: 'granted', resolvedBy: sam }
			});
		}
	});

	it('gives a socket past its lease a close, and its reconnect the frame it missed', async () => {
		const opening = store.catchUp(null);
		if (!opening || opening === 'invalid_cursor') throw new Error('expected an opening');
		const socket = open(sam, { opening });
		await post(store, 'Still there?', 20);
		const later = now + liveRules.leaseMs + 1;

		expect(publish(later)).toBe(0);
		expect(socket.closed).toEqual({ code: 4001, reason: 'lease_ended' });
		expect(types(socket)).toEqual(['ready', 'closing']);

		// The client reconnects at once from the cursor it holds, and is checked again.
		const again = store.catchUp(opening.head);
		if (!again || again === 'invalid_cursor') throw new Error('expected a catch-up');
		const reconnected = open(sam, { at: later, opening: again });
		expect(
			reconnected.frames.map((frame) =>
				frame.type === 'message' ? frame.message.body : frame.type
			)
		).toEqual(['ready', 'Still there?']);
		expect(readAttachment(reconnected)?.until).toBe(later + liveRules.leaseMs);
	});

	it('empties the queue with nobody watching, so nothing is replayed to a later viewer', async () => {
		await post(store, 'Nobody is here', 1);
		expect(publish()).toBe(0);
		const late = open(sam);
		await post(store, 'Now someone is', 2);
		publish();
		expect(
			late.frames.map((frame) => (frame.type === 'message' ? frame.message.body : frame.type))
		).toEqual(['ready', 'Now someone is']);
	});
});
