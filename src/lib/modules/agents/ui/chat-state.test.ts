import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Message, MessageAnswering, MessageStatus } from '../domain/message';
import { ChatState } from './chat-state.svelte';
import { LiveChannel } from './live-channel.svelte';
import { fakeSockets } from './live-socket.testing';

// What an open chat does with frames, the fallback poll, and the latest read (stage 8): previews
// and attempts, polling only without a socket, and starting over when it has fallen too far behind.
// The socket and `fetch` are stand-ins; the channel and the state are the real ones.

const agentId = '01m9dg51rbfpnpkgmptc3wxkxv';
const agent = `agent:${agentId}` as const;
const urls = {
	feed: `/api/agents/${agentId}/messages`,
	latest: `/api/agents/${agentId}/messages/latest`
};

let minute = 0;
function message(id: string, overrides: Partial<Message> = {}): Message {
	return {
		id,
		agent,
		author: 'user:sam',
		body: `body of ${id}`,
		createdAt: new Date(Date.UTC(2026, 11, 13, 10, minute++)),
		causeId: null,
		status: 'delivered',
		reason: null,
		clientId: `client-${id}`,
		answering: null,
		cursor: `cursor-${id}`,
		...overrides
	};
}
const reply = (id: string, causeId: string, overrides: Partial<Message> = {}) =>
	message(id, { author: agent, causeId, clientId: null, ...overrides });

/** What `fetch` was asked for, as path and query, and what it answers. */
const requests: string[] = [];
let answer: (url: string) => Response | Promise<Response> = () => Response.json({});

function world(first: { items?: Message[]; older?: string | null; head?: string } = {}) {
	const sockets = fakeSockets();
	const live = new LiveChannel({ path: `/api/agents/${agentId}/live`, open: sockets.open });
	const chat = new ChatState({
		agent,
		live,
		urls,
		first: { items: first.items ?? [], older: first.older ?? null, head: first.head ?? 'head-1' }
	});
	chat.start();
	const frame = {
		message: (item: Message, cursor = item.cursor) =>
			sockets.last.frame({ type: 'message', message: item, cursor }),
		token: (
			causeId: string,
			text: string,
			at: { attempt?: number; seq?: number; answering?: MessageAnswering | null } = {}
		) =>
			sockets.last.frame({
				type: 'token',
				causeId,
				answering: at.answering ?? null,
				attempt: at.attempt ?? 1,
				seq: at.seq ?? 0,
				text
			})
	};
	return { chat, live, sockets, frame };
}

const ids = (chat: ChatState) => chat.messages.map((item) => item.id);
const statusOf = (chat: ChatState, id: string): MessageStatus | undefined =>
	chat.messages.find((item) => item.id === id)?.status;
const feedRequests = () => requests.filter((url) => url.startsWith(`${urls.feed}?`));
const latestRequests = () => requests.filter((url) => url.startsWith(urls.latest));

beforeEach(() => {
	minute = 0;
	requests.length = 0;
	answer = () => Response.json({ items: [], next: null });
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-12-13T10:00:00Z'));
	vi.spyOn(Math, 'random').mockReturnValue(0);
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => {
			requests.push(url);
			return answer(url);
		})
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('opening', () => {
	it('opens the socket from the head the page loaded with, and requests nothing', () => {
		const { chat, sockets } = world({ items: [message('m-1')], older: 'older-1', head: 'head-7' });

		expect(sockets.last.query).toEqual({ after: 'head-7' });
		expect(ids(chat)).toEqual(['m-1']);
		expect(chat.older).toBe('older-1');
		// Never the conversation from its first message.
		expect(requests).toEqual([]);
	});
});

describe('pushed messages', () => {
	it('adds a new message and replaces one whose status changed', () => {
		const { chat, sockets, frame } = world();
		sockets.last.ready();

		frame.message(message('m-1'));
		frame.message(message('m-1', { status: 'thinking', cursor: 'cursor-2' }));

		expect(ids(chat)).toEqual(['m-1']);
		expect(statusOf(chat, 'm-1')).toBe('thinking');
		expect(chat.messages[0].createdAt).toBeInstanceOf(Date);
	});

	it('reconnects from the last message it was pushed', () => {
		const { sockets, frame } = world({ head: 'head-1' });
		sockets.last.ready({ cursor: 'head-1' });
		frame.message(message('m-1'), 'cursor-5');
		frame.message(message('m-2'), 'cursor-6');

		sockets.last.drop(1006);
		vi.advanceTimersByTime(1000);

		expect(sockets.last.query).toMatchObject({ after: 'cursor-6', resume: '1006' });
	});

	it('does not take `ready` for having caught up: the changes come as frames', () => {
		const { sockets } = world({ head: 'head-1' });
		// The head is ahead of us, and the catch-up frames have not arrived when the socket drops.
		sockets.last.ready({ cursor: 'head-9' });

		sockets.last.drop(1006);
		vi.advanceTimersByTime(1000);

		expect(sockets.last.query).toMatchObject({ after: 'head-1' });
	});

	it('keeps what frames already brought when the send answers late', () => {
		const { chat, sockets, frame } = world();
		sockets.last.ready();
		const mine = message('m-1');
		frame.message({ ...mine, status: 'thinking' });

		chat.sent(mine);

		expect(statusOf(chat, 'm-1')).toBe('thinking');
	});

	it('adds a sent message no frame has brought yet', () => {
		const { chat } = world();

		chat.sent(message('m-1'));

		expect(ids(chat)).toEqual(['m-1']);
		expect(chat.awaitingReply).toBe(true);
	});
});

describe('token previews', () => {
	it('shows the reply as it is written, in order, keyed by the message it answers', () => {
		const { chat, sockets, frame } = world({ items: [message('m-1', { status: 'thinking' })] });
		sockets.last.ready();

		frame.token('m-1', 'I can ', { seq: 0 });
		frame.token('m-1', 'create forums ', { seq: 1 });
		frame.token('m-1', 'and post.', { seq: 2 });

		expect(chat.previews).toEqual([
			{ causeId: 'm-1', answering: null, attempt: 1, seq: 2, text: 'I can create forums and post.' }
		]);
	});

	it('is replaced by the stored reply, and nothing of the preview remains', () => {
		const { chat, sockets, frame } = world({ items: [message('m-1', { status: 'thinking' })] });
		sockets.last.ready();
		frame.token('m-1', 'Creating the forum Allotment Swap.');

		frame.message(message('m-1', { status: 'answered' }));
		// The root settling `answered` is not the reply: the preview stays until the reply lands.
		expect(chat.previews).toHaveLength(1);
		frame.message(reply('m-2', 'm-1', { body: 'Created the forum Allotment Swap (place:p-1)' }));

		expect(chat.previews).toEqual([]);
		expect(chat.messages.map((item) => item.body)).toContain(
			'Created the forum Allotment Swap (place:p-1)'
		);
	});

	it('starts over when the next model takes over: none of the first one’s words remain', () => {
		const { chat, sockets, frame } = world({ items: [message('m-1', { status: 'thinking' })] });
		sockets.last.ready();
		frame.token('m-1', 'The first model says ', { attempt: 1, seq: 0 });
		frame.token('m-1', 'half a thing', { attempt: 1, seq: 1 });

		frame.token('m-1', 'The second ', { attempt: 2, seq: 0 });
		frame.token('m-1', 'answers.', { attempt: 2, seq: 1 });

		expect(chat.previews).toHaveLength(1);
		expect(chat.previews[0]).toMatchObject({ attempt: 2, text: 'The second answers.' });
	});

	it('drops a frame from an attempt already replaced, and one it has already shown', () => {
		const { chat, sockets, frame } = world({ items: [message('m-1', { status: 'thinking' })] });
		sockets.last.ready();
		frame.token('m-1', 'Second ', { attempt: 2, seq: 0 });
		frame.token('m-1', 'model.', { attempt: 2, seq: 1 });

		frame.token('m-1', 'late words of the first', { attempt: 1, seq: 7 });
		frame.token('m-1', 'model.', { attempt: 2, seq: 1 });

		expect(chat.previews[0].text).toBe('Second model.');
	});

	it('starts over when the same attempt begins again (a turn that was retried)', () => {
		const { chat, sockets, frame } = world({ items: [message('m-1', { status: 'thinking' })] });
		sockets.last.ready();
		frame.token('m-1', 'A first try ', { seq: 0 });
		frame.token('m-1', 'that died.', { seq: 1 });

		frame.token('m-1', 'A second try.', { seq: 0 });

		expect(chat.previews[0].text).toBe('A second try.');
	});

	it('disappears when the message settles refused or failed, with no reply', () => {
		for (const status of ['refused', 'failed'] as const) {
			const { chat, sockets, frame } = world({ items: [message('m-1', { status: 'thinking' })] });
			sockets.last.ready();
			frame.token('m-1', 'Something it may not say');

			frame.message(message('m-1', { status, reason: 'A guardrail stopped the answer.' }));

			expect(chat.previews).toEqual([]);
			expect(ids(chat)).toEqual(['m-1']);
		}
	});

	it('heads the preview of an answer to mail or a webhook from the frame itself', () => {
		const { chat, sockets, frame } = world();
		sockets.last.ready();
		const answering = { channel: 'email', label: 'Seed Swap ideas' } as const;

		// The mail is not in the chat: `mail-1` is no message this chat holds.
		frame.token('mail-1', 'About your ', { answering });
		frame.token('mail-1', 'seed swap.', { answering, seq: 1 });

		expect(chat.previews).toEqual([
			{ causeId: 'mail-1', answering, attempt: 1, seq: 1, text: 'About your seed swap.' }
		]);

		frame.message(reply('m-9', 'mail-1', { answering }));
		expect(chat.previews).toEqual([]);
	});

	it('a refusal told in chat replaces the preview of an arrival, like any reply', () => {
		const { chat, sockets, frame } = world();
		sockets.last.ready();
		const answering = { channel: 'webhook', label: 'Zapier: allotment form' } as const;
		frame.token('delivery-1', 'Creating ', { answering });

		frame.message(reply('m-9', 'delivery-1', { answering, body: 'That is outside my scope.' }));

		expect(chat.previews).toEqual([]);
	});

	it('keeps one preview per message being answered', () => {
		const { chat, sockets, frame } = world();
		sockets.last.ready();

		frame.token('m-1', 'To the first.');
		frame.token('m-2', 'To the second.');
		frame.message(reply('m-3', 'm-1'));

		expect(chat.previews.map((preview) => preview.causeId)).toEqual(['m-2']);
	});

	it('never previews something already answered', () => {
		const { chat, sockets, frame } = world({
			items: [message('m-1', { status: 'answered' }), reply('m-2', 'm-1')]
		});
		sockets.last.ready();

		frame.token('m-1', 'A late word.', { seq: 4 });

		expect(chat.previews).toEqual([]);
	});

	it('shows that words came before when it joins a reply part-way', () => {
		const { chat, sockets, frame } = world({ items: [message('m-1', { status: 'thinking' })] });
		sockets.last.ready();

		frame.token('m-1', 'the end of a sentence.', { seq: 3 });

		expect(chat.previews[0].text).toBe('…the end of a sentence.');
	});

	it('loses a preview in flight with its socket; the stored reply still arrives', () => {
		const { chat, sockets, frame } = world({ items: [message('m-1', { status: 'thinking' })] });
		sockets.last.ready();
		frame.token('m-1', 'Half a reply');

		sockets.last.drop(1006);
		expect(chat.previews).toEqual([]);

		vi.advanceTimersByTime(1000);
		sockets.last.ready();
		frame.message(reply('m-2', 'm-1'));
		expect(ids(chat)).toEqual(['m-1', 'm-2']);
	});

	it('is never a message: a token is not stored in the list', () => {
		const { chat, sockets, frame } = world();
		sockets.last.ready();

		frame.token('m-1', 'Only a preview.');

		expect(chat.messages).toEqual([]);
	});
});

describe('polling, only without a socket', () => {
	it('does not poll while the socket is open', async () => {
		const { chat, sockets } = world({ items: [message('m-1')] });
		sockets.last.ready();

		expect(chat.pollMs).toBeNull();
		await chat.poll();

		expect(requests).toEqual([]);
	});

	it('polls every second while a reply is owed and every five otherwise, with no socket', () => {
		const owed = world({ items: [message('m-1', { status: 'thinking' })] });
		const idle = world({ items: [message('m-1', { status: 'answered' }), reply('m-2', 'm-1')] });

		// Still connecting: no socket is open yet.
		expect(owed.chat.pollMs).toBe(1000);
		expect(idle.chat.pollMs).toBe(5000);

		owed.sockets.last.drop(1006);
		expect(owed.chat.pollMs).toBe(1000);
	});

	it('stops polling the moment a socket is `ready`, and starts again when it drops', () => {
		const { chat, sockets } = world();
		expect(chat.pollMs).toBe(5000);

		sockets.last.ready();
		expect(chat.pollMs).toBeNull();

		sockets.last.drop(1012);
		expect(chat.pollMs).toBe(5000);
	});

	it('reads the feed after its cursor, one bounded page, and moves the cursor', async () => {
		const { chat, sockets } = world({ items: [message('m-1')], head: 'head-1' });
		sockets.last.drop(1006);
		const answered = { ...message('m-1'), status: 'answered', cursor: 'cursor-8' };
		const theReply = { ...reply('m-2', 'm-1'), cursor: 'cursor-9' };
		answer = () => Response.json({ items: [answered, theReply], next: null });

		await chat.poll();

		expect(requests).toEqual([`${urls.feed}?limit=50&after=head-1`]);
		expect(ids(chat)).toEqual(['m-1', 'm-2']);
		expect(statusOf(chat, 'm-1')).toBe('answered');
		expect(chat.messages[1].createdAt).toBeInstanceOf(Date);

		await chat.poll();
		expect(requests[1]).toBe(`${urls.feed}?limit=50&after=cursor-9`);
	});

	it('drops a preview when the poll brings its reply', async () => {
		const { chat, sockets, frame } = world({ items: [message('m-1', { status: 'thinking' })] });
		sockets.last.ready();
		frame.token('m-1', 'Half');
		sockets.last.drop(4002);
		answer = () => Response.json({ items: [reply('m-2', 'm-1')], next: null });

		await chat.poll();

		expect(chat.previews).toEqual([]);
	});

	it('throws away an answer that a socket overtook', async () => {
		const { chat, sockets, frame } = world({ items: [message('m-1')], head: 'head-1' });
		sockets.last.drop(1006);
		let release!: (response: Response) => void;
		answer = () => new Promise<Response>((resolve) => (release = resolve));
		const polling = chat.poll();

		// The socket comes back, from the same cursor, and brings a newer state than the poll read.
		vi.advanceTimersByTime(1000);
		sockets.last.ready();
		frame.message(message('m-1', { status: 'answered', cursor: 'cursor-9' }));
		release(
			Response.json({
				items: [{ ...message('m-1'), status: 'thinking', cursor: 'cursor-5' }],
				next: null
			})
		);
		await polling;

		expect(statusOf(chat, 'm-1')).toBe('answered');
		sockets.last.drop(1006);
		vi.advanceTimersByTime(1000);
		expect(sockets.last.query).toMatchObject({ after: 'cursor-9' });
	});

	it('says so when the feed cannot be read, and clears it when it can', async () => {
		const { chat, sockets } = world();
		sockets.last.drop(1006);
		answer = () => new Response(null, { status: 502 });

		await chat.poll();
		expect(chat.problem).toBe('The conversation could not be refreshed. Retrying.');

		answer = () => Response.json({ items: [], next: null });
		await chat.poll();
		expect(chat.problem).toBeNull();
	});

	it('makes one request at a time', async () => {
		const { chat, sockets } = world();
		sockets.last.drop(1006);

		await Promise.all([chat.poll(), chat.poll(), chat.poll()]);

		expect(requests).toHaveLength(1);
	});

	it('stops with the socket when the viewer may no longer read: 4401, 4403, 4404', async () => {
		for (const code of [4401, 4403, 4404]) {
			requests.length = 0;
			const { chat, sockets } = world({ items: [message('m-1', { status: 'thinking' })] });
			sockets.last.ready();

			sockets.last.drop(code);

			expect(chat.pollMs).toBeNull();
			await chat.poll();
			expect(requests).toEqual([]);
			expect(chat.stopped?.code).toBe(code);
		}
	});

	it('says why: a removed member is told they are no longer a member', () => {
		const { chat, sockets } = world();
		sockets.last.ready();

		sockets.last.drop(4403);

		expect(chat.stopped).toEqual({
			code: 4403,
			message: 'You are no longer a member of this organisation.'
		});
	});

	it('stops on the `closing` frame alone, before the browser reports the close', async () => {
		const { chat, sockets } = world({ items: [message('m-1', { status: 'thinking' })] });
		sockets.last.ready();

		sockets.last.closing('not_a_member');

		expect(chat.stopped).toEqual({
			code: 4403,
			message: 'You are no longer a member of this organisation.'
		});
		expect(chat.pollMs).toBeNull();
		await chat.poll();
		expect(requests).toEqual([]);
	});

	it('reloads once for a cursor refused in a `closing` frame, however late the close comes', async () => {
		const { chat, sockets } = world({ items: [message('m-1')], head: 'stale' });
		answer = () => Response.json({ items: [message('m-5')], older: null, head: 'head-5' });
		const refused = sockets.last;

		refused.closing('invalid_cursor');
		await vi.waitFor(() => expect(sockets.opened).toHaveLength(2));
		refused.drop(4400);
		await vi.advanceTimersByTimeAsync(10_000);

		expect(latestRequests()).toHaveLength(1);
		expect(sockets.opened).toHaveLength(2);
		expect(ids(chat)).toEqual(['m-5']);
	});

	it('keeps polling, quietly, in a tab that a newer one replaced (4002)', () => {
		const { chat, sockets } = world();
		sockets.last.ready();

		sockets.last.drop(4002);

		expect(chat.pollMs).toBe(5000);
		expect(chat.stopped).toBeNull();
	});
});

describe('far behind', () => {
	const newest = () => ({
		items: [message('m-60'), reply('m-61', 'm-60')],
		older: 'older-60',
		head: 'head-99'
	});

	it('reads the latest messages once, replaces the list, and reconnects from their head', async () => {
		const { chat, sockets, frame } = world({ items: [message('m-1')], head: 'head-1' });
		sockets.last.ready();
		frame.token('m-1', 'a preview from before');
		sockets.last.drop(1012);
		vi.advanceTimersByTime(1000);
		answer = () => Response.json(newest());

		// More than 50 changed while it was away.
		sockets.last.ready({ cursor: 'head-99', catchUp: false });
		await vi.waitFor(() => expect(sockets.opened).toHaveLength(3));

		expect(requests).toEqual([`${urls.latest}?limit=50`]);
		expect(ids(chat)).toEqual(['m-60', 'm-61']);
		expect(chat.older).toBe('older-60');
		expect(chat.previews).toEqual([]);
		expect(sockets.opened[1].closedWith).toBe(1000);
		// A fresh start, not a resume: the socket it replaced was not lost.
		expect(sockets.last.query).toEqual({ after: 'head-99' });
		// Never a walk forward through everything it missed.
		expect(feedRequests()).toEqual([]);
	});

	it('neither polls nor applies frames while the history is being read again', async () => {
		const { chat, sockets, frame } = world({ items: [message('m-1')], head: 'head-1' });
		let release!: (response: Response) => void;
		answer = () => new Promise<Response>((resolve) => (release = resolve));

		sockets.last.ready({ cursor: 'head-99', catchUp: false });
		expect(chat.pollMs).toBeNull();
		await chat.poll();
		// Published after the read began: it is in that read, or after its head.
		frame.message(message('m-70'), 'cursor-70');
		expect(ids(chat)).toEqual(['m-1']);

		release(Response.json(newest()));
		await vi.waitFor(() => expect(sockets.opened).toHaveLength(2));

		expect(ids(chat)).toEqual(['m-60', 'm-61']);
		expect(sockets.last.query).toEqual({ after: 'head-99' });
		expect(feedRequests()).toEqual([]);
	});

	it('tries the whole thing again, after a wait, when the latest read fails', async () => {
		const { chat, sockets } = world({ items: [message('m-1')], head: 'head-1' });
		answer = () => new Response(null, { status: 503 });

		sockets.last.ready({ cursor: 'head-99', catchUp: false });
		await vi.waitFor(() => expect(chat.problem).not.toBeNull());

		// Still behind: it must not start walking the feed from its old cursor.
		expect(chat.pollMs).toBeNull();
		expect(ids(chat)).toEqual(['m-1']);
		expect(sockets.opened).toHaveLength(1);

		answer = () => Response.json(newest());
		vi.advanceTimersByTime(1000);
		expect(sockets.last.query).toMatchObject({ after: 'head-1' });
		sockets.last.ready({ cursor: 'head-99', catchUp: false });
		await vi.waitFor(() => expect(sockets.opened).toHaveLength(3));

		expect(ids(chat)).toEqual(['m-60', 'm-61']);
		expect(sockets.last.query).toMatchObject({ after: 'head-99' });
		expect(chat.problem).toBeNull();
		expect(latestRequests()).toHaveLength(2);
		expect(feedRequests()).toEqual([]);
	});

	it('starts over from the latest when the poll finds itself more than a page behind', async () => {
		const { chat, sockets } = world({ items: [message('m-1')], head: 'head-1' });
		sockets.last.drop(1006);
		answer = (url) =>
			url.startsWith(urls.latest)
				? Response.json(newest())
				: Response.json({ items: [message('m-2')], next: 'more' });

		await chat.poll();

		expect(requests).toEqual([`${urls.feed}?limit=50&after=head-1`, `${urls.latest}?limit=50`]);
		expect(ids(chat)).toEqual(['m-60', 'm-61']);
		// The socket is still backing off; it will connect from the new head when its wait ends.
		expect(sockets.opened).toHaveLength(1);
		vi.advanceTimersByTime(1000);
		expect(sockets.last.query).toMatchObject({ after: 'head-99' });
	});
});

describe('a cursor the server refused', () => {
	it('reads the latest messages and reconnects, once, when the socket closes 4400', async () => {
		const { chat, sockets } = world({ items: [message('m-1')], head: 'stale' });
		answer = () => Response.json({ items: [message('m-5')], older: null, head: 'head-5' });

		sockets.last.drop(4400);
		await vi.waitFor(() => expect(sockets.opened).toHaveLength(2));

		expect(requests).toEqual([`${urls.latest}?limit=50`]);
		expect(ids(chat)).toEqual(['m-5']);
		expect(sockets.last.query).toMatchObject({ after: 'head-5', resume: '4400' });
		expect(chat.stopped).toBeNull();
	});

	it('gives up, and says so, when the fresh cursor is refused too', async () => {
		const { chat, sockets } = world({ head: 'stale' });
		answer = () => Response.json({ items: [], older: null, head: 'head-5' });
		sockets.last.drop(4400);
		await vi.waitFor(() => expect(sockets.opened).toHaveLength(2));

		sockets.last.drop(4400);
		await vi.advanceTimersByTimeAsync(60_000);

		expect(sockets.opened).toHaveLength(2);
		expect(latestRequests()).toHaveLength(1);
		expect(chat.stopped).toEqual({
			code: 4400,
			message: 'Live updates stopped: the conversation could not be resumed.'
		});
		expect(chat.pollMs).toBeNull();
	});

	it('starts over from the latest when the poll is answered 400', async () => {
		const { chat, sockets } = world({ items: [message('m-1')], head: 'stale' });
		sockets.last.drop(1006);
		answer = (url) =>
			url.startsWith(urls.latest)
				? Response.json({ items: [message('m-5')], older: null, head: 'head-5' })
				: Response.json({ error: { code: 'invalid_cursor', message: 'no' } }, { status: 400 });

		await chat.poll();

		expect(ids(chat)).toEqual(['m-5']);
		answer = () => Response.json({ items: [], next: null });
		await chat.poll();
		expect(requests.at(-1)).toBe(`${urls.feed}?limit=50&after=head-5`);
	});
});

describe('load earlier messages', () => {
	it('adds the 50 before, above, and remembers the page above that', async () => {
		const { chat } = world({ items: [message('m-51'), message('m-52')], older: 'older-51' });
		answer = () =>
			Response.json({ items: [message('m-49'), message('m-50')], older: 'older-49', head: 'h' });

		await chat.loadEarlier();

		expect(requests).toEqual([`${urls.latest}?limit=50&before=older-51`]);
		expect(ids(chat)).toEqual(['m-49', 'm-50', 'm-51', 'm-52']);
		expect(chat.older).toBe('older-49');
		expect(chat.loadingEarlier).toBe(false);
	});

	it('has nothing more to load at the start of the conversation', async () => {
		const { chat } = world({ items: [message('m-2')], older: 'older-2' });
		answer = () => Response.json({ items: [message('m-1')], older: null, head: 'h' });

		await chat.loadEarlier();
		expect(chat.older).toBeNull();

		await chat.loadEarlier();
		expect(requests).toHaveLength(1);
	});

	it('never adds a message twice', async () => {
		const { chat } = world({ items: [message('m-2'), message('m-3')], older: 'older-2' });
		answer = () =>
			Response.json({ items: [message('m-1'), message('m-2')], older: null, head: 'h' });

		await chat.loadEarlier();

		expect(ids(chat)).toEqual(['m-1', 'm-2', 'm-3']);
	});

	it('does not move the feed cursor: an older page says nothing about what was missed', async () => {
		const { chat, sockets } = world({ items: [message('m-2')], older: 'older-2', head: 'head-1' });
		answer = () => Response.json({ items: [message('m-1')], older: null, head: 'head-99' });

		await chat.loadEarlier();
		sockets.last.drop(1006);
		vi.advanceTimersByTime(1000);

		expect(sockets.last.query).toMatchObject({ after: 'head-1' });
	});

	it('says so when the page cannot be read, and keeps its place', async () => {
		const { chat } = world({ items: [message('m-2')], older: 'older-2' });
		answer = () => new Response(null, { status: 500 });

		await chat.loadEarlier();

		expect(chat.problem).toBe('Earlier messages could not be loaded. Try again.');
		expect(chat.older).toBe('older-2');
		expect(ids(chat)).toEqual(['m-2']);
	});
});
