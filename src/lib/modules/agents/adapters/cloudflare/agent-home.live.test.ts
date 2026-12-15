import { Miniflare } from 'miniflare';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { LiveFrame, LiveViewer } from '../../domain/live';

// Live chat against the real `AgentHome` (agents stage 8), in workerd: the one place the
// Hibernation API itself is exercised (`acceptWebSocket`, attachments, tags, the `ping`
// auto-response, close codes, and a `101` through `AgentHomes.live`'s re-wrap). The home and its
// two adapters are bundled as `worker.js` imports them, and a small Worker stands where the app's
// routes and the turns consumer do. The Queue is bound and has no consumer, so a turn stays
// `thinking` until a test settles it, as the consumer would.
//
// One thing the runtime does that shapes the client: when the home closes a socket whose client
// has never sent a frame, the `closing` frame and the Close frame arrive at once, but the
// connection itself stays up for seconds (about ten, measured here with Node's WebSocket), so a
// client that waits for its `close` event waits too. After one `ping` the close is immediate. So
// every socket here pings once it is `ready`, as a client should, and the tests read the `closing`
// frame as well as the close code.

const worker = `
import { AgentHome } from './home.js';
import { createAgentHomes, createTurnHomes } from './homes.js';
export { AgentHome };
const revive = (key, value) =>
	value && typeof value === 'object' && '$date' in value ? new Date(value.$date) : value;
export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		const agentId = url.searchParams.get('agent');
		const homes = createAgentHomes(env.AGENT_HOME, { ownerOf: async () => null });
		if (url.pathname === '/live') {
			const { organizationId, ...viewer } = JSON.parse(request.headers.get('x-test-viewer'));
			return homes.live({ agentId, organizationId }, viewer, request);
		}
		// A refusal, asked for from inside the Worker, so the test holds no half-made upgrade.
		const told = async (response) =>
			Response.json({ status: response.status, body: await response.json().catch(() => null) });
		const upgrade = { headers: { upgrade: 'websocket' } };
		if (url.pathname === '/refused') {
			const { organizationId, ...viewer } = JSON.parse(request.headers.get('x-test-viewer'));
			const asked = new Request('https://app/live', upgrade);
			return told(await homes.live({ agentId, organizationId }, viewer, asked));
		}
		if (url.pathname === '/raw') {
			const stub = env.AGENT_HOME.get(env.AGENT_HOME.idFromName(agentId));
			const init = url.searchParams.has('upgrade') ? upgrade : {};
			return told(await stub.fetch(new Request('https://agent-home/live', init)));
		}
		const { port, method, args } = JSON.parse(await request.text(), revive);
		try {
			const target = port === 'turns' ? createTurnHomes(env.AGENT_HOME) : homes;
			return Response.json({ answer: (await target[method](...args)) ?? null });
		} catch (error) {
			return Response.json({ thrown: { name: error.name, code: error.code } });
		}
	}
};
`;

async function bundled(entry: string): Promise<string> {
	const root = process.cwd().split('\\').join('/');
	const result = await build({
		configFile: false,
		logLevel: 'error',
		resolve: { alias: { $lib: `${root}/src/lib` } },
		build: {
			write: false,
			minify: false,
			target: 'esnext',
			lib: { entry, formats: ['es'], fileName: 'bundle' },
			rollupOptions: { external: [/^cloudflare:/, /^node:/] }
		}
	});
	const outputs = Array.isArray(result) ? result : [result];
	for (const output of outputs) {
		if (!('output' in output)) continue;
		for (const chunk of output.output) if (chunk.type === 'chunk') return chunk.code;
	}
	throw new Error(`nothing was bundled for ${entry}`);
}

let miniflare: Miniflare;
let made = 0;
/** Every client socket a test opened, to close before the runtime goes away. */
const clients: { close(): void; readonly opened: Opened }[] = [];

beforeAll(async () => {
	const folder = 'src/lib/modules/agents/adapters/cloudflare';
	miniflare = new Miniflare({
		compatibilityDate: '2026-07-10',
		compatibilityFlags: ['nodejs_compat'],
		modules: [
			{ type: 'ESModule', path: 'index.js', contents: worker },
			{ type: 'ESModule', path: 'home.js', contents: await bundled(`${folder}/agent-home.do.ts`) },
			{ type: 'ESModule', path: 'homes.js', contents: await bundled(`${folder}/agent-homes.ts`) }
		],
		durableObjects: { AGENT_HOME: { className: 'AgentHome', useSQLite: true } },
		d1Databases: ['DB'],
		queueProducers: { TURNS: { queueName: 'address-turns' } }
	});
	await miniflare.ready;
}, 60_000);

afterAll(async () => {
	for (const client of clients) if (!client.opened.closed) client.close();
	const started = Date.now();
	while (clients.some((client) => !client.opened.closed) && Date.now() - started < 5000) {
		await sleep(10);
	}
	await miniflare?.dispose();
});

const day = (ms: number) => ({ $date: ms });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(what: string, read: () => T | null | undefined | false, ms = 8000) {
	const started = Date.now();
	for (;;) {
		const value = read();
		if (value) return value;
		if (Date.now() - started > ms) throw new Error(`timed out waiting for ${what}`);
		await sleep(10);
	}
}

interface Opened {
	readonly frames: (LiveFrame | string)[];
	readonly catchUp: string | null;
	closed: { code: number; reason: string } | null;
	send(text: string): void;
}

/** One agent in its own home, with what a test does to it. */
async function agent() {
	const agentId = `agent-live-${String(++made).padStart(4, '0')}`;
	const key = { agentId, organizationId: 'org-a' };
	const now = Date.now();

	async function call<T = unknown>(port: 'homes' | 'turns', method: string, ...args: unknown[]) {
		const response = await miniflare.dispatchFetch(`http://app/rpc?agent=${agentId}`, {
			method: 'POST',
			body: JSON.stringify({ port, method, args })
		});
		const body = (await response.json()) as { answer?: T; thrown?: { name: string; code: string } };
		if (body.thrown) throw Object.assign(new Error(body.thrown.name), body.thrown);
		return body.answer as T;
	}

	type Asked = Partial<LiveViewer> & { viewer: `user:${string}` };
	const named = (viewer: Asked) =>
		JSON.stringify({
			organizationId: 'org-a',
			until: Date.now() + 15 * 60_000,
			after: null,
			...viewer
		});
	const told = async (response: { json(): Promise<unknown> }) =>
		(await response.json()) as { status: number; body: unknown };

	/** An upgrade the home should refuse: its status and JSON, as the route would receive them. */
	async function refused(viewer: Asked) {
		return told(
			await miniflare.dispatchFetch(`http://app/refused?agent=${agentId}`, {
				headers: { 'x-test-viewer': named(viewer) }
			})
		);
	}

	/** The home's `fetch`, reached without the route's header. */
	async function raw(upgrade: boolean) {
		const query = upgrade ? '&upgrade=1' : '';
		return told(await miniflare.dispatchFetch(`http://app/raw?agent=${agentId}${query}`));
	}

	async function open(viewer: Asked): Promise<Opened> {
		const response = await miniflare.dispatchFetch(`http://app/live?agent=${agentId}`, {
			headers: { upgrade: 'websocket', 'x-test-viewer': named(viewer) }
		});
		const socket = response.webSocket;
		if (response.status !== 101 || !socket) {
			throw new Error(`expected an upgrade, got ${response.status}: ${await response.text()}`);
		}
		const opened: Opened = {
			frames: [],
			catchUp: response.headers.get('x-live-catch-up'),
			closed: null,
			send: (text) => socket.send(text)
		};
		let ponged = false;
		socket.addEventListener('message', (event) => {
			const text = String(event.data);
			if (text === 'pong' && !ponged) ponged = true;
			else opened.frames.push(text.startsWith('{') ? (JSON.parse(text) as LiveFrame) : text);
		});
		socket.addEventListener('close', (event) => {
			opened.closed = { code: event.code, reason: event.reason };
		});
		socket.accept();
		clients.push({
			opened,
			close: () => {
				try {
					socket.close(1000, 'done');
				} catch {
					// Already closing.
				}
			}
		});
		await until('ready', () => opened.frames.length > 0);
		// One ping, answered by the runtime without waking the home: see the note at the top.
		socket.send('ping');
		await until('the first pong', () => ponged);
		return opened;
	}

	const born = async () =>
		call('homes', 'birth', {
			agentId,
			name: 'Scout',
			purpose: 'Find forums',
			owner: { organizationId: 'org-a', bornBy: 'user:sam', jurisdiction: null },
			actor: 'user:sam',
			bornAt: day(now - 3_600_000),
			ownerAddress: {
				id: 'addr-owner',
				localPart: 'scout.0000000000000000',
				givenTo: 'user:sam',
				label: 'Owner',
				policy: { accept: 'anyone' },
				until: null,
				actor: 'user:sam',
				at: day(now - 3_600_000)
			}
		});

	const post = (body: string, clientId: string, author = 'user:sam') =>
		call<{ message: { id: string; cursor: string } }>('homes', 'post', key, {
			draft: { body, clientId },
			author,
			trust: 'instruction',
			at: day(Date.now())
		});

	const stream = (text: string, causeId = 'root-1', seq = 0) =>
		call<{ watching: number }>('turns', 'stream', agentId, {
			causeId,
			answering: null,
			attempt: 1,
			seq,
			text
		});

	return { agentId, key, call, refused, raw, open, born, post, stream };
}

/** A frame as a test reads it: its type, and what matters of it. */
function seen(frames: readonly (LiveFrame | string)[]): string[] {
	return frames.map((frame) => {
		if (typeof frame === 'string') return frame;
		if (frame.type === 'message') return `message ${frame.message.status} "${frame.message.body}"`;
		if (frame.type === 'token') return `token "${frame.text}"`;
		if (frame.type === 'closing') return `closing ${frame.error.code}`;
		if (frame.type === 'approval') return `approval ${frame.approval.status}`;
		return frame.type;
	});
}

describe('AgentHome live sockets, in workerd', () => {
	it('refuses an upgrade it should not accept, in JSON, and accepts nothing', async () => {
		const scout = await agent();

		// Never born: not found, and its internal calls find no sockets and write nothing.
		expect(await scout.refused({ viewer: 'user:sam' })).toMatchObject({
			status: 404,
			body: { error: { code: 'not_found' } }
		});
		expect(await scout.stream('hello')).toEqual({ watching: 0 });
		expect(await scout.call('homes', 'dropViewer', scout.agentId, 'user:sam')).toEqual({
			closed: 0
		});

		await scout.born();
		expect(await scout.refused({ viewer: 'user:bob', organizationId: 'org-b' })).toMatchObject({
			status: 404,
			body: { error: { code: 'not_found' } }
		});
		expect(await scout.refused({ viewer: 'user:sam', after: 'garbage' })).toEqual({
			status: 400,
			body: {
				error: {
					code: 'invalid_cursor',
					message:
						'That cursor did not come from this conversation. Start again from the latest messages.'
				}
			}
		});

		// Only the app's route reaches the home's `fetch`: anything else is refused.
		expect(await scout.raw(false)).toMatchObject({ status: 426 });
		expect(await scout.raw(true)).toMatchObject({
			status: 400,
			body: { error: { code: 'invalid_request' } }
		});
		expect(await scout.stream('hello')).toEqual({ watching: 0 });
	});

	it('pushes each committed change and each token to every viewer, in order', async () => {
		const scout = await agent();
		await scout.born();
		const opening = await scout.call<{ chat: { head: string } }>('homes', 'opening', scout.key);
		const sam = await scout.open({ viewer: 'user:sam', after: opening.chat.head });
		const ana = await scout.open({ viewer: 'user:ana', after: opening.chat.head });
		expect(sam.catchUp).toBe('0');
		expect(sam.frames[0]).toMatchObject({
			type: 'ready',
			cursor: opening.chat.head,
			catchUp: true
		});

		// Posted: `delivered` at once; the alarm hands it to the Queue and marks it `thinking`.
		const { message } = await scout.post('What can you do?', 'c-1');
		await until('thinking', () => sam.frames.length >= 3);
		expect(seen(sam.frames)).toEqual([
			'ready',
			'message delivered "What can you do?"',
			'message thinking "What can you do?"'
		]);

		// The consumer: the context says someone is watching, tokens are relayed, then it settles.
		const context = await scout.call<{ live: boolean; answering: null }>(
			'turns',
			'turnContext',
			scout.agentId,
			message.id
		);
		expect(context).toMatchObject({ live: true, answering: null });
		expect(await scout.stream('I can', message.id, 0)).toEqual({ watching: 2 });
		expect(await scout.stream(' create forums.', message.id, 1)).toEqual({ watching: 2 });
		await scout.call('turns', 'settle', scout.agentId, message.id, {
			kind: 'answered',
			body: 'I can create forums.'
		});
		await until('the reply', () => sam.frames.length >= 7 && ana.frames.length >= 7);

		expect(seen(sam.frames)).toEqual([
			'ready',
			'message delivered "What can you do?"',
			'message thinking "What can you do?"',
			'token "I can"',
			'token " create forums."',
			'message answered "What can you do?"',
			'message delivered "I can create forums."'
		]);
		// Each socket has its own `ready` (its own lease); everything after it is the same.
		expect(ana.frames.slice(1)).toEqual(sam.frames.slice(1));
		expect(sam.frames[3]).toEqual({
			type: 'token',
			causeId: message.id,
			answering: null,
			attempt: 1,
			seq: 0,
			text: 'I can'
		});

		// A socket that reconnects from the first frame's cursor is sent what it missed.
		const first = sam.frames[1];
		const cursor = typeof first !== 'string' && first.type === 'message' ? first.cursor : null;
		const back = await scout.open({ viewer: 'user:ana', after: cursor });
		await until('the catch-up', () => back.frames.length >= 3);
		expect(back.catchUp).toBe('2');
		expect(seen(back.frames)).toEqual([
			'ready',
			'message answered "What can you do?"',
			'message delivered "I can create forums."'
		]);
	});

	it('answers `ping` itself, and closes a socket whose client sends anything else', async () => {
		const scout = await agent();
		await scout.born();
		const socket = await scout.open({ viewer: 'user:sam' });

		socket.send('ping');
		await until('pong', () => socket.frames.includes('pong'));
		expect(socket.closed).toBeNull();

		socket.send('{"type":"message","body":"hello"}');
		await until('the close', () => socket.closed);
		expect(seen(socket.frames).at(-1)).toBe('closing receive_only');
		expect(socket.closed).toEqual({ code: 4400, reason: 'receive_only' });
		expect(await scout.stream('anyone?')).toEqual({ watching: 0 });
	});

	it("closes a removed member's sockets at once, and nobody else's", async () => {
		const scout = await agent();
		await scout.born();
		const hers = [
			await scout.open({ viewer: 'user:ana' }),
			await scout.open({ viewer: 'user:ana' })
		];
		const his = await scout.open({ viewer: 'user:sam' });

		expect(await scout.call('homes', 'dropViewer', scout.agentId, 'user:ana')).toEqual({
			closed: 2
		});

		for (const socket of hers) {
			await until('the close', () => socket.closed);
			expect(seen(socket.frames)).toEqual(['ready', 'closing not_a_member']);
			expect(socket.closed).toEqual({ code: 4403, reason: 'not_a_member' });
		}

		// Nothing more reaches her; he still gets every frame.
		expect(await scout.stream('still here')).toEqual({ watching: 1 });
		await until('his token', () => seen(his.frames).includes('token "still here"'));
		expect(his.closed).toBeNull();
		expect(seen(hers[1].frames).at(-1)).toBe('closing not_a_member');
	});

	it('closes a socket past its lease instead of sending to it', async () => {
		const scout = await agent();
		await scout.born();
		const brief = await scout.open({ viewer: 'user:sam', until: Date.now() + 250 });
		const lasting = await scout.open({ viewer: 'user:ana' });
		const ready = brief.frames[0];
		expect(typeof ready !== 'string' && ready.type === 'ready' && ready.lease).toBeTruthy();
		await sleep(400);

		expect(await scout.stream('late')).toEqual({ watching: 1 });

		await until('the close', () => brief.closed);
		expect(seen(brief.frames)).toEqual(['ready', 'closing lease_ended']);
		expect(brief.closed).toEqual({ code: 4001, reason: 'lease_ended' });
		await until('her token', () => seen(lasting.frames).includes('token "late"'));
	});

	it("makes room for a viewer's sixth socket by closing their oldest", async () => {
		const scout = await agent();
		await scout.born();
		const soon = Date.now() + 10 * 60_000;
		const mine: Opened[] = [];
		for (let i = 0; i < 5; i++) {
			mine.push(await scout.open({ viewer: 'user:sam', until: soon + i * 1000 }));
		}
		const sixth = await scout.open({ viewer: 'user:sam' });

		await until('the close', () => mine[0].closed);
		expect(seen(mine[0].frames)).toEqual(['ready', 'closing replaced']);
		expect(mine[0].closed).toEqual({ code: 4002, reason: 'replaced' });
		expect(await scout.stream('to five')).toEqual({ watching: 5 });
		await until('the token', () => seen(sixth.frames).includes('token "to five"'));
		expect(mine.slice(1).map((socket) => seen(socket.frames).includes('closing replaced'))).toEqual(
			[false, false, false, false]
		);
	});

	it('turns a bad cursor into the domain error, for the feed and the history', async () => {
		const scout = await agent();
		await scout.born();
		await scout.post('Hello', 'c-1');
		const refused = { name: 'InvalidCursorError', code: 'invalid_cursor' };
		await expect(scout.call('homes', 'messages', scout.key, 'garbage', 10)).rejects.toMatchObject(
			refused
		);
		await expect(scout.call('homes', 'latest', scout.key, 'garbage', 10)).rejects.toMatchObject(
			refused
		);
		const latest = await scout.call<{ items: unknown[]; older: null; head: string }>(
			'homes',
			'latest',
			scout.key,
			null,
			50
		);
		expect(latest.items).toHaveLength(1);
		expect(await scout.call('homes', 'messages', scout.key, latest.head, 10)).toEqual({
			items: [],
			next: null
		});
	});
});

describe('AgentHome recall RPCs (recall R2), in workerd', () => {
	it('answers a recall call, reads and changes the settings, and leaves a read pointer once', async () => {
		const scout = await agent();
		await scout.born();
		const posted = await scout.post('What do you remember about COMP2041?', 'c-recall');
		const turn = posted.message.id;

		const answered = await scout.call<{
			answer: { data: unknown };
			tainted: boolean;
			meter: object;
		}>('turns', 'recall', scout.agentId, turn, { tool: 'resolve', name: 'COMP2041' });
		expect(answered).toMatchObject({
			answer: { data: { tool: 'resolve', rows: [], truncated: false } },
			tainted: false,
			meter: { rowsWritten: 0, rows: 0 }
		});
		// workerd reports what the answer read.
		expect((answered.meter as { rowsRead: number }).rowsRead).toBeGreaterThan(0);

		const read = {
			turn,
			place: 'place:00000000-0000-4000-8000-0000000000cc',
			label: 'comp2041-assignments',
			thread: 'outage',
			fromVersion: 1,
			version: 4,
			hash: '0123456789abcdef0123456789abcdef',
			topics: [],
			at: day(Date.now())
		};
		const first = await scout.call<{ written: boolean; pointer: { address: string } }>(
			'turns',
			'recordRead',
			scout.agentId,
			read
		);
		expect(first).toMatchObject({
			written: true,
			pointer: { address: 'place:00000000-0000-4000-8000-0000000000cc/thread/outage' }
		});
		expect(await scout.call('turns', 'recordRead', scout.agentId, read)).toMatchObject({
			written: false
		});

		expect(await scout.call('homes', 'recallStatus', scout.key)).toMatchObject({
			settings: { on: true, history: false, content: { email: false, webhook: false } }
		});
		const off = await scout.call('homes', 'changeRecall', scout.key, { on: false }, 'user:sam');
		expect(off).toMatchObject({ settings: { on: false }, updatedBy: 'user:sam' });
		expect(
			await scout.call('turns', 'recall', scout.agentId, turn, { tool: 'tail', terms: ['x'] })
		).toMatchObject({ answer: { data: { error: 'recall_off' } } });
		// Another organisation's caller sees no home.
		await expect(
			scout.call('homes', 'recallStatus', { ...scout.key, organizationId: 'org-b' })
		).rejects.toMatchObject({ name: 'AgentNotFoundError' });
	});

	it('refuses to load the recall fixture outside APP_ENV=test', async () => {
		const scout = await agent();
		await scout.born();
		await expect(scout.call('homes', 'loadRecallFixture', scout.key, {})).rejects.toBeTruthy();
		expect(await scout.call('homes', 'recallStatus', scout.key)).toMatchObject({
			remembered: { waiting: 0 }
		});
	});
});
