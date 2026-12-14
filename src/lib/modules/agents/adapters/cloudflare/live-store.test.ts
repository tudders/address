import { beforeEach, describe, expect, it } from 'vitest';

import { liveRules } from '../../domain/live';
import type { ItemDraft } from '../../domain/item';
import type { HookIssue } from '../../ports/agent-homes';
import { AgentStore, type AgentStorage } from './agent-store';
import { validateExtraction } from '../../domain/recall';
import type { ExtractPointer } from '../../ports/extract-homes';
import { deliverOutbox } from './deliver-outbox';
import { newHookSecret, signV1 } from './hook-signature';
import {
	cursorTag,
	encodeHistory,
	encodeSeq,
	readFeedCursor,
	readHistoryCursor
} from './inbox-schema';
import { memoryStorage } from './memory-storage.testing';
import { queueExtract } from './queue-extract';

// Live chat in the home's store (agents stage 8): cursors that name their agent and refuse, the
// "latest N" history read, the page's one first read, what a turn's context says a reply will
// answer, what a live socket is caught up with, and what each committed write publishes. Real SQL
// on Node's SQLite. None of it writes a row.

const t0 = new Date('2026-12-12T10:00:00Z');
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
const forumId = '3f2a8c4e-1b2d-4e5f-8a9b-0c1d2e3f4a5b';
const agentId = 'agent-scout-0001';
const tag = cursorTag(agentId);

const birth = {
	agentId,
	name: 'Scout',
	purpose: 'Find forums',
	owner: { organizationId: 'org-a', bornBy: 'user:sam', jurisdiction: null },
	actor: 'user:sam',
	bornAt: t0,
	ownerAddress: {
		id: 'addr-owner',
		localPart: 'scout.0000000000000000',
		givenTo: 'user:sam',
		label: 'Owner',
		policy: { accept: 'anyone' as const },
		until: null,
		actor: 'user:sam',
		at: t0
	}
};

const hook: HookIssue = {
	id: 'hookzapier000001',
	givenTo: 'Zapier: allotment form',
	label: null,
	trust: 'instruction',
	tools: ['post'],
	places: [`place:${forumId}`],
	dailyTurns: 20,
	secret: newHookSecret(),
	actor: 'user:sam',
	at: t0
};

let storage: ReturnType<typeof memoryStorage>;
let store: AgentStore;
let ids: number;

beforeEach(async () => {
	ids = 0;
	storage = memoryStorage();
	store = new AgentStore(
		storage,
		() => `id-${String(++ids).padStart(5, '0')}`,
		() => forumId
	);
	await store.birth(birth);
	await store.issueHook(hook);
	store.takePublished();
});

const targets = (minutes: number) => ({
	directory: { project: async () => {} },
	turns: { begin: async () => null, act: async () => {} },
	now: () => at(minutes)
});

async function send(body: string, minutes = 1, author = 'user:sam') {
	const posted = await store.post({
		draft: { body, clientId: `c-${minutes}-${body.length}` },
		author,
		trust: 'instruction',
		at: at(minutes)
	});
	if (!posted || posted === 'conflict') throw new Error('expected a stored message');
	return posted.message;
}

const mail = (overrides: Partial<ItemDraft> = {}): ItemDraft => ({
	channel: 'email',
	locale: 'email:<m1@example.com>',
	author: 'person:sam@example.com',
	authorLabel: 'Sam',
	trust: 'instruction',
	subject: 'Seed Swap ideas',
	body: 'Create a forum called Seed Swap',
	contentHash: 'sha256:m1',
	externalId: '<m1@example.com>',
	attachments: [],
	meta: null,
	edges: [],
	...overrides
});

async function mailed(draft = mail(), minutes = 1) {
	const arrived = await store.arrive({
		draft,
		at: at(minutes),
		via: { addressId: 'addr-owner', sender: 'sam@example.com', authenticated: true }
	});
	if (!arrived || !('item' in arrived)) throw new Error('expected a stored mail');
	return arrived.item;
}

async function delivered(text: string, id = 'msg_1', minutes = 2) {
	const when = at(minutes);
	const timestamp = Math.floor(when.getTime() / 1000);
	const body = JSON.stringify({ subject: 'Form entry', text });
	const received = await store.receiveHook(
		{
			hookId: hook.id,
			delivery: {
				scheme: 'v1',
				id,
				timestamp,
				signatures: [await signV1(hook.secret, id, timestamp, body)],
				body
			},
			at: when
		},
		when
	);
	if (!received.ok) throw new Error(`expected a stored delivery, got ${received.reason}`);
	return received.arrived.item;
}

/** A conversation of `turns` answered messages: two chat items and three feed changes each. */
async function conversation(turns: number, from = 1) {
	for (let i = from; i < from + turns; i++) {
		const message = await send(`Question ${i}`, i);
		await store.settle(message.id, { kind: 'answered', body: `Answer ${i}` }, at(i));
	}
	store.takePublished();
}

function feed(after: string | null, limit = 50) {
	const page = store.messages(after, limit);
	if (page === 'invalid_cursor') throw new Error('expected the cursor to be accepted');
	return page;
}

function latest(before: string | null = null, limit = 50) {
	const page = store.latest(before, limit);
	if (!page || page === 'invalid_cursor') throw new Error('expected a page');
	return page;
}

const untagged = (seq: number) => btoa(`m${seq}`).replace(/=+$/, '');

describe('chat cursors', () => {
	it('name their agent', async () => {
		const message = await send('hello');
		expect(tag).toBe('out-0001');
		expect(atob(message.cursor)).toBe(`m1.${tag}`);
		expect(readFeedCursor(message.cursor, tag)).toEqual({ ok: true, seq: 1, tagged: true });
		expect(readFeedCursor(null, tag)).toEqual({ ok: true, seq: null, tagged: false });
		expect(readHistoryCursor(encodeHistory(7, tag), tag)).toEqual({ ok: true, n: 7 });
		expect(readHistoryCursor(null, tag)).toEqual({ ok: true, n: null });
	});

	it('refuse an unreadable `after` instead of replaying the conversation', async () => {
		await conversation(3);
		for (const bad of ['garbage', '', '!!!', btoa('m'), btoa('m-1'), btoa('x12'), btoa('m1x')]) {
			expect(store.messages(bad, 10), bad).toBe('invalid_cursor');
		}
	});

	it("refuse another agent's cursor", async () => {
		await conversation(3);
		expect(store.messages(encodeSeq(2, 'ren-0002'), 10)).toBe('invalid_cursor');
		expect(store.latest(encodeHistory(2, 'ren-0002'), 10)).toBe('invalid_cursor');
	});

	it('refuse a cursor from the future, tagged or not', async () => {
		await conversation(3);
		const head = 9;
		expect(feed(encodeSeq(head, tag)).items).toEqual([]);
		expect(store.messages(encodeSeq(head + 1, tag), 10)).toBe('invalid_cursor');
		expect(store.messages(untagged(head + 1), 10)).toBe('invalid_cursor');
	});

	it('refuse the wrong kind', async () => {
		await conversation(3);
		const page = latest(null, 2);
		expect(store.messages(page.older, 10)).toBe('invalid_cursor');
		expect(store.latest(page.head, 10)).toBe('invalid_cursor');
		expect(store.latest(page.items[0].cursor, 10)).toBe('invalid_cursor');
	});

	it('still read a cursor issued before stage 8 that is not ahead of the feed', async () => {
		await conversation(3);
		expect(feed(untagged(7)).items.map((message) => message.body)).toEqual([
			'Question 3',
			'Answer 3'
		]);
		expect(feed(untagged(0)).items).toHaveLength(6);
	});

	it('start from the beginning with no cursor, and read no head for it', async () => {
		await conversation(3);
		const before = storage.statements.length;
		expect(feed(null).items).toHaveLength(6);
		expect(storage.statements.slice(before).map((statement) => statement.query)).not.toContainEqual(
			expect.stringContaining('MAX(seq)')
		);
	});

	it('page forward with tagged cursors, no gaps or repeats', async () => {
		await conversation(4);
		const bodies: string[] = [];
		let cursor: string | null = null;
		do {
			const page = feed(cursor, 3);
			bodies.push(...page.items.map((message) => message.body));
			cursor = page.next;
		} while (cursor);
		expect(bodies).toEqual([1, 2, 3, 4].flatMap((i) => [`Question ${i}`, `Answer ${i}`]));
	});
});

describe('latest', () => {
	it('answers the newest messages, oldest first, with where to go on from', async () => {
		await conversation(60);
		const page = latest();
		expect(page.items).toHaveLength(50);
		expect(page.items[0].body).toBe('Question 36');
		expect(page.items.at(-1)?.body).toBe('Answer 60');
		expect(page.older).not.toBeNull();
		// The head is the feed's cursor now: nothing after it, and the next change is.
		expect(feed(page.head).items).toEqual([]);
		const next = await send('One more', 100);
		expect(feed(page.head).items.map((message) => message.id)).toEqual([next.id]);
	});

	it('scrolls back a page at a time to the start, with no gap or repeat', async () => {
		await conversation(60);
		const bodies: string[] = [];
		let before: string | null = null;
		let pages = 0;
		do {
			const page = latest(before);
			bodies.unshift(...page.items.map((message) => message.body));
			before = page.older;
			pages++;
		} while (before);
		expect(pages).toBe(3);
		expect(bodies).toEqual(
			Array.from({ length: 60 }, (_, i) => [`Question ${i + 1}`, `Answer ${i + 1}`]).flat()
		);
	});

	it('ends with `older: null` exactly at the first message', async () => {
		await conversation(25);
		expect(latest(null, 50)).toMatchObject({ older: null });
		expect(latest(null, 50).items).toHaveLength(50);
		expect(latest(null, 49).older).not.toBeNull();
	});

	it('shows a message at its latest status, by when it arrived', async () => {
		const first = await send('First', 1);
		const second = await send('Second', 2);
		await store.settle(first.id, { kind: 'answered', body: 'To the first' }, at(3));
		expect(latest().items.map((message) => [message.body, message.status])).toEqual([
			['First', 'answered'],
			['Second', 'delivered'],
			['To the first', 'delivered']
		]);
		expect(second.status).toBe('delivered');
	});

	it('holds replies to mail and webhooks, never the arrivals, however much mail there is', async () => {
		await send('Hello', 1);
		const owned = await mailed(mail(), 2);
		await store.settle(owned.id, { kind: 'answered', body: 'Created it.' }, at(3));
		for (let i = 0; i < 40; i++) {
			await mailed(
				mail({
					author: `person:grower${i}@example.com`,
					trust: 'content',
					externalId: `<s-${i}@example.com>`,
					locale: `email:<s-${i}@example.com>`
				}),
				4 + i
			);
		}
		const page = latest();
		expect(page.items.map((message) => [message.body, message.answering])).toEqual([
			['Hello', null],
			['Created it.', { channel: 'email', label: 'Seed Swap ideas' }]
		]);
		expect(page.older).toBeNull();
	});

	it('refuses a `before` this conversation never gave out', async () => {
		await conversation(5);
		for (const bad of ['garbage', '', encodeHistory(999, tag), btoa('h3'), encodeSeq(3, tag)]) {
			expect(store.latest(bad, 10), bad).toBe('invalid_cursor');
		}
		expect(latest(encodeHistory(3, tag), 10).items.length).toBeGreaterThan(0);
	});

	it('never reads more than a page allows, and writes nothing', async () => {
		await conversation(120);
		const written = store.rowsWritten;
		expect(latest(null, 5000).items).toHaveLength(liveRules.historyMax);
		expect(latest(null, 0).items).toHaveLength(1);
		expect(store.rowsWritten).toBe(written);
	});

	it('answers an empty conversation with nothing, and a head to start from', () => {
		const page = latest();
		expect(page).toEqual({ items: [], older: null, head: encodeSeq(0, tag) });
		expect(feed(page.head).items).toEqual([]);
	});
});

describe('opening', () => {
	it('answers every first read of the page in one call, each as its own route would', async () => {
		await conversation(30);
		const owned = await mailed(mail(), 40);
		await deliverOutbox(store, targets(41));
		const asked = await send('Create a public forum called Open Day', 42);
		await store.propose(
			asked.id,
			[{ tool: 'create_forum', title: 'Open Day', visibility: 'public' }],
			false,
			at(43)
		);
		store.takePublished();
		const now = at(50);
		const written = store.rowsWritten;

		const opening = store.opening(now);

		expect(opening).toEqual({
			profile: store.profile(),
			chat: latest(null, 50),
			approvals: store.approvals('pending', null, 50),
			inbox: store.inbox({
				q: null,
				channel: null,
				author: null,
				locale: null,
				before: null,
				limit: 25
			}),
			addresses: store.addresses(null, 50),
			hooks: store.hooks(null, 50, now),
			trail: store.trail(null, 50)
		});
		expect(opening?.chat.items).toHaveLength(50);
		expect(opening?.chat.older).not.toBeNull();
		expect(opening?.approvals.items).toHaveLength(1);
		expect(opening?.inbox.items).toHaveLength(25);
		expect(opening?.inbox.next).not.toBeNull();
		expect(opening?.inbox.items.map((entry) => entry.id)).toContain(owned.id);
		expect(opening?.hooks.items.map((listed) => listed.id)).toEqual([hook.id]);
		expect(opening?.trail.next).not.toBeNull();
		expect(store.rowsWritten).toBe(written);
	});

	it("carries no secret: not an issued hook's, and not the legacy one", async () => {
		// The pre-stage-7 secret, as home migration 9 leaves it: hook `legacy`.
		const legacy = 'whsec_legacylegacylegacylegacy';
		storage.db
			.prepare(
				`INSERT INTO hook (id, given_to, label, trust, scope, daily_turns, scheme, secret, issued_at,
				 revoked_at, receipt_id) SELECT 'legacy', 'Legacy webhook', NULL, 'content', NULL, NULL,
				 'legacy', ?, 0, NULL, id FROM receipt LIMIT 1`
			)
			.run(legacy);
		expect(store.legacyHook()?.secret).toBe(legacy);

		const opening = store.opening(at(1));
		expect(opening?.hooks.items.map((listed) => listed.id).sort()).toEqual([hook.id, 'legacy']);
		const wire = JSON.stringify(opening);
		expect(wire).not.toContain(hook.secret);
		expect(wire).not.toContain(legacy);
		expect(wire).not.toContain('secret');
	});
});

describe("a turn's context", () => {
	it('says when the root was stored, and that a chat reply answers nothing else', async () => {
		const message = await send('What can you do?', 7);
		const context = store.turnContext(message.id);
		expect(context?.message.receivedAt).toEqual(at(7));
		expect(context?.answering).toBeNull();
		expect(context).not.toHaveProperty('live');
	});

	it("says a mail's reply will answer its subject", async () => {
		const owned = await mailed(mail(), 3);
		const context = store.turnContext(owned.id);
		expect(context?.message.receivedAt).toEqual(at(3));
		expect(context?.answering).toEqual({ channel: 'email', label: 'Seed Swap ideas' });
		expect(
			store.turnContext((await mailed(mail({ subject: null, externalId: '<m2@x>' }), 4)).id)
		).toMatchObject({ answering: { channel: 'email', label: '(no subject)' } });
	});

	it("says a delivery's reply will answer its hook, and reads the hook once for it", async () => {
		const item = await delivered('Post the welcome in Allotment Swap');
		const before = storage.statements.length;
		const context = store.turnContext(item.id);
		expect(context?.answering).toEqual({ channel: 'webhook', label: 'Zapier: allotment form' });
		expect(context?.initiator).toMatchObject({ kind: 'hook', revoked: false });
		// One read for what the turn reads, and one for who asked and what it answers: as stage 7.
		const hookReads = storage.statements
			.slice(before)
			.filter((statement) => statement.query.includes('FROM hook'));
		expect(hookReads).toHaveLength(2);
	});

	it('names the same thing the stored reply then carries', async () => {
		const item = await delivered('Post the welcome');
		const context = store.turnContext(item.id);
		const settled = await store.settle(item.id, { kind: 'answered', body: 'Posted.' }, at(3));
		expect(settled?.reply?.answering).toEqual(context?.answering);
	});
});

describe('catching a socket up', () => {
	it('answers the head and what changed since the cursor', async () => {
		const first = await send('First', 1);
		await store.settle(first.id, { kind: 'answered', body: 'Reply' }, at(2));
		const caught = store.catchUp(first.cursor);
		expect(caught).toEqual({
			head: encodeSeq(3, tag),
			changes: feed(first.cursor).items,
			complete: true
		});
		expect(caught !== 'invalid_cursor' && caught?.changes.map((m) => m.status)).toEqual([
			'answered',
			'delivered'
		]);
	});

	it('sends nothing but the head with no cursor, or a cursor at the head', async () => {
		await conversation(3);
		const head = encodeSeq(9, tag);
		expect(store.catchUp(null)).toEqual({ head, changes: [], complete: true });
		expect(store.catchUp(head)).toEqual({ head, changes: [], complete: true });
	});

	it('tells a client more than 50 changes behind to reload, and reads no more than 51', async () => {
		const first = await send('First', 1);
		await conversation(26, 2); // 52 messages changed after the first
		const before = storage.statements.length;
		expect(store.catchUp(first.cursor)).toEqual({
			head: encodeSeq(79, tag),
			changes: [],
			complete: false
		});
		const reads = storage.statements.slice(before);
		expect(reads.map((statement) => statement.bindings.at(-1))).toContain(liveRules.catchUpMax + 1);
		expect(reads.every((statement) => statement.rowsWritten === 0)).toBe(true);
	});

	it('sends exactly 50 changes inline', async () => {
		const first = await send('First', 1);
		await conversation(25, 2);
		const caught = store.catchUp(first.cursor);
		expect(caught).toMatchObject({ complete: true });
		expect(caught !== 'invalid_cursor' && caught?.changes).toHaveLength(50);
	});

	it('refuses a cursor it never gave out', async () => {
		await conversation(2);
		for (const bad of ['garbage', encodeSeq(99, tag), encodeSeq(1, 'ren-0002'), untagged(99)]) {
			expect(store.catchUp(bad), bad).toBe('invalid_cursor');
		}
		expect(store.catchUp(latest().older ?? encodeHistory(1, tag))).toBe('invalid_cursor');
		expect(store.catchUp(untagged(1))).toMatchObject({ complete: true });
	});
});

describe('publishing after commit', () => {
	const taken = () => {
		const { messages, approvals } = store.takePublished();
		return {
			messages: messages.map((message) => [message.body, message.status]),
			approvals: approvals.map((approval) => [approval.status, approval.action.destination])
		};
	};

	it("publishes a member's message when it is stored, and nothing for a retry", async () => {
		const message = await send('What can you do?');
		expect(store.takePublished()).toEqual({ messages: [message], approvals: [] });
		expect(store.takePublished()).toEqual({ messages: [], approvals: [] });

		await send('What can you do?');
		expect(taken()).toEqual({ messages: [], approvals: [] });
	});

	it('publishes `thinking` when the alarm hands a chat message on', async () => {
		const message = await send('What can you do?');
		store.takePublished();
		await deliverOutbox(store, targets(2));
		const { messages } = store.takePublished();
		expect(messages).toEqual([feed(message.cursor).items[0]]);
		expect(messages[0]).toMatchObject({ id: message.id, status: 'thinking' });

		// A second mark moves nothing, and publishes nothing.
		store.markThinking(message.id);
		expect(taken().messages).toEqual([]);
	});

	it('publishes the root at its new status and then the reply, as the feed holds them', async () => {
		const message = await send('What can you do?');
		store.takePublished();
		const settled = await store.settle(
			message.id,
			{ kind: 'answered', body: 'I can create forums.' },
			at(2)
		);
		const { messages, approvals } = store.takePublished();
		expect(messages).toEqual([settled?.message, settled?.reply]);
		expect(messages).toEqual(feed(message.cursor).items);
		expect(approvals).toEqual([]);

		// Settling a settled message changes nothing.
		await store.settle(message.id, { kind: 'answered', body: 'Again' }, at(3));
		expect(taken().messages).toEqual([]);
	});

	it('publishes a refused or failed chat root, which has no reply', async () => {
		const refused = await send('One');
		const failed = await send('Two', 2);
		store.takePublished();
		await store.settle(refused.id, { kind: 'refused', reason: 'Over budget today.' }, at(3));
		await store.settle(failed.id, { kind: 'failed', reason: 'The model did not answer.' }, at(4));
		expect(taken().messages).toEqual([
			['One', 'refused'],
			['Two', 'failed']
		]);
	});

	it('never publishes an arrival, only the reply to it', async () => {
		const owned = await mailed();
		expect(taken()).toEqual({ messages: [], approvals: [] });
		await deliverOutbox(store, targets(2)); // the arrival's own `thinking`: no place in the feed
		expect(taken()).toEqual({ messages: [], approvals: [] });

		const settled = await store.settle(owned.id, { kind: 'answered', body: 'Created it.' }, at(3));
		const { messages } = store.takePublished();
		expect(messages).toEqual([settled?.reply]);
		expect(messages[0]).toMatchObject({
			causeId: owned.id,
			answering: { channel: 'email', label: 'Seed Swap ideas' }
		});
	});

	it('publishes the reply that tells a refused or failed arrival in chat', async () => {
		const owned = await mailed();
		const item = await delivered('Post the welcome');
		await store.settle(owned.id, { kind: 'refused', reason: 'Over budget today.' }, at(3));
		await store.settle(item.id, { kind: 'failed', reason: 'The model did not answer.' }, at(4));
		const { messages } = store.takePublished();
		expect(messages.map((message) => [message.body, message.causeId, message.answering])).toEqual([
			['Over budget today.', owned.id, { channel: 'email', label: 'Seed Swap ideas' }],
			[
				'The model did not answer.',
				item.id,
				{ channel: 'webhook', label: 'Zapier: allotment form' }
			]
		]);
	});

	it('publishes a hook refused at the gate as its reply, and no approval', async () => {
		const item = await delivered('Create a forum called Spam');
		const proposed = await store.propose(
			item.id,
			[{ tool: 'create_forum', title: 'Spam' }],
			false,
			at(3)
		);
		expect(proposed?.gate).toEqual({ decision: 'refused', reason: 'outside_scope' });
		expect(store.takePublished()).toEqual({ messages: [proposed?.reply], approvals: [] });
	});

	it('publishes a chat root refused at the gate', async () => {
		const message = await send('Do two things');
		store.takePublished();
		const proposed = await store.propose(
			message.id,
			[
				{ tool: 'create_forum', title: 'A' },
				{ tool: 'create_forum', title: 'B' }
			],
			false,
			at(2)
		);
		expect(proposed?.gate).toMatchObject({ decision: 'refused' });
		expect(taken()).toEqual({ messages: [['Do two things', 'refused']], approvals: [] });
	});

	it('publishes an action that waits: the root, the reply, then the approval', async () => {
		const message = await send('Create a public forum called Open Day');
		store.takePublished();
		const proposed = await store.propose(
			message.id,
			[{ tool: 'create_forum', title: 'Open Day', visibility: 'public' }],
			false,
			at(2)
		);
		const { messages, approvals } = store.takePublished();
		expect(messages).toEqual(feed(message.cursor).items);
		expect(messages.map((published) => published.status)).toEqual(['answered', 'delivered']);
		expect(messages[1]).toEqual(proposed?.reply);
		expect(approvals).toEqual(store.approvals('pending', null, 10).items);
		expect(approvals[0]).toMatchObject({
			id: proposed?.approval?.id,
			status: 'pending',
			reason: 'public',
			action: { initiator: 'user:sam', tool: 'create_forum' }
		});

		// Asking again answers with what was recorded, and publishes nothing.
		await store.propose(message.id, [{ tool: 'create_forum', title: 'Open Day' }], false, at(3));
		expect(taken()).toEqual({ messages: [], approvals: [] });
	});

	it("publishes an admin's decision, once", async () => {
		const message = await send('Create a public forum called Open Day');
		const proposed = await store.propose(
			message.id,
			[{ tool: 'create_forum', title: 'Open Day', visibility: 'public' }],
			false,
			at(2)
		);
		store.takePublished();
		const change = { decision: 'grant' as const, actor: 'user:sam' as const, at: at(3) };
		store.resolveApproval(proposed!.approval!.id, change);
		const { messages, approvals } = store.takePublished();
		expect(messages).toEqual([]);
		expect(approvals).toEqual(store.approvals('granted', null, 10).items);
		expect(approvals[0]).toMatchObject({ status: 'granted', resolvedBy: 'user:sam' });

		store.resolveApproval(proposed!.approval!.id, change);
		expect(store.resolveApproval(proposed!.approval!.id, { ...change, decision: 'revoke' })).toBe(
			'conflict'
		);
		expect(taken()).toEqual({ messages: [], approvals: [] });
	});

	it('publishes a revoke as the approval alone', async () => {
		const message = await send('Create a public forum called Open Day');
		const proposed = await store.propose(
			message.id,
			[{ tool: 'create_forum', title: 'Open Day', visibility: 'public' }],
			false,
			at(2)
		);
		store.takePublished();
		store.resolveApproval(proposed!.approval!.id, {
			decision: 'revoke',
			actor: 'user:sam',
			at: at(3)
		});
		expect(taken()).toEqual({ messages: [], approvals: [['revoked', `place:${forumId}`]] });
	});

	it('publishes a granted action that ran: its reply, and its approval', async () => {
		const message = await send('Create a public forum called Open Day');
		const proposed = await store.propose(
			message.id,
			[{ tool: 'create_forum', title: 'Open Day', visibility: 'public' }],
			false,
			at(2)
		);
		store.resolveApproval(proposed!.approval!.id, {
			decision: 'grant',
			actor: 'user:sam',
			at: at(3)
		});
		await deliverOutbox(store, targets(4));
		store.takePublished();

		const reused = '9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b';
		const outcome = {
			ok: true as const,
			result: { kind: 'created' as const, placeId: reused, placeReceiptId: 'pr-1' }
		};
		const completed = await store.complete(proposed!.action.id, outcome, 'Created Open Day', at(5));
		const { messages, approvals } = store.takePublished();
		// The root settled when the action began to wait, so only the reply is new in the feed.
		expect(messages).toEqual([completed?.reply]);
		expect(approvals).toEqual(store.approvals('granted', null, 10).items);
		expect(approvals[0].action.destination).toBe(`place:${reused}`);

		await store.complete(proposed!.action.id, outcome, 'Created Open Day', at(6));
		expect(taken()).toEqual({ messages: [], approvals: [] });
	});

	it('publishes an action that ran at once: the root, then the reply, and no approval', async () => {
		const message = await send('Create a forum called Bean Club');
		store.takePublished();
		const proposed = await store.propose(
			message.id,
			[{ tool: 'create_forum', title: 'Bean Club' }],
			false,
			at(2)
		);
		expect(proposed?.gate).toEqual({ decision: 'run' });
		// `ready`: nothing in the feed changed yet.
		expect(taken()).toEqual({ messages: [], approvals: [] });

		const completed = await store.complete(
			proposed!.action.id,
			{ ok: true, result: { kind: 'created', placeId: forumId, placeReceiptId: 'pr-1' } },
			'Created the forum Bean Club',
			at(3)
		);
		const { messages, approvals } = store.takePublished();
		expect(messages).toEqual(feed(message.cursor).items);
		expect(messages.map((published) => [published.body, published.status])).toEqual([
			['Create a forum called Bean Club', 'answered'],
			['Created the forum Bean Club', 'delivered']
		]);
		expect(messages[1]).toEqual(completed?.reply);
		expect(approvals).toEqual([]);
	});

	it('publishes nothing for the writes that give no row a place in the feed', async () => {
		await store.issueAddress({
			id: 'addr-list',
			localPart: 'scout.1111111111111111',
			givenTo: 'list:gardening',
			label: null,
			policy: { accept: 'anyone' },
			until: null,
			actor: 'user:sam',
			at: t0
		});
		await store.admit('addr-owner', {
			author: 'person:sam@example.com',
			externalId: '<m1@example.com>',
			sender: 'sam@example.com',
			authenticated: true,
			at: at(1)
		});
		await mailed(); // owner mail: starts a turn
		await mailed(mail({ author: 'person:bob@example.com', trust: 'content', externalId: '<b@x>' }));
		await delivered('Post the welcome');
		await store.issueHook({ ...hook, id: 'hookother0000001', secret: newHookSecret() });
		await store.revokeHook('hookother0000001', { actor: 'user:sam', at: at(2) });
		await store.revokeAddress('addr-list', { actor: 'user:sam', at: at(2) });
		await store.amend({
			amendment: { purpose: 'Find forums and swaps' },
			actor: 'user:sam',
			at: at(2)
		});
		await store.birth(birth);
		// The alarm: the listing, and the arrival pass marking both arrivals `thinking`.
		await deliverOutbox(store, targets(3));
		expect(store.rowsWritten).toBeGreaterThan(0);
		expect(taken()).toEqual({ messages: [], approvals: [] });
	});

	it("publishes nothing for recall's writes, and gives no chat row a new place (recall R1)", async () => {
		const sent = await store.post({
			draft: { body: "I'm enrolled in COMP2041 Software Construction", clientId: 'c-recall' },
			author: 'user:sam',
			trust: 'instruction',
			at: at(1)
		});
		if (!sent || sent === 'conflict') throw new Error('expected a stored message');
		await store.settle(sent.message.id, { kind: 'answered', body: 'Noted.' }, at(2));
		store.takePublished();
		const head = store.latest(null, 1);
		const pointers: ExtractPointer[] = [];

		// The alarm hands the batch on, the consumer reads it and writes it back, twice.
		await deliverOutbox(store, {
			...targets(3),
			interpreter: queueExtract({ send: async (pointer) => pointers.push(pointer) }),
			handOnDelayMs: 0
		});
		expect(pointers).toHaveLength(1);
		const batch = store.extractionBatch(pointers[0])!;
		const body = batch.items[0].body;
		const validated = validateExtraction(batch, {
			items: [
				{
					n: batch.items[0].n,
					nodes: [
						{ key: 'course:comp2041', label: 'COMP2041', aliases: ['Software Construction'] }
					],
					claims: [
						{
							s: 'user:sam',
							p: 'enrolled-in',
							o: 'course:comp2041',
							from: '2026-06-03',
							span: [body.indexOf('enrolled'), body.length],
							conf: 90
						}
					]
				}
			]
		});
		if (!validated.ok) throw new Error('expected a readable answer');
		const before = store.rowsWritten;
		expect(store.recordExtraction(validated.write)).toMatchObject({ claims: 1, duplicate: false });
		expect(store.recordExtraction(validated.write)).toMatchObject({ duplicate: true });
		expect(store.rowsWritten).toBeGreaterThan(before);
		store.resolve('Software Construction');
		store.item(sent.message.id);

		expect(taken()).toEqual({ messages: [], approvals: [] });
		expect(store.latest(null, 1)).toEqual(head);
	});

	it('publishes nothing from a transaction that did not commit', async () => {
		let fail = false;
		const inner = memoryStorage();
		const failing: AgentStorage = {
			sql: inner.sql,
			transactionSync<T>(closure: () => T): T {
				return inner.transactionSync(() => {
					const result = closure();
					if (fail) throw new Error('the commit failed');
					return result;
				});
			}
		};
		const flaky = new AgentStore(failing);
		await flaky.birth(birth);
		fail = true;
		await expect(
			flaky.post({
				draft: { body: 'Lost', clientId: 'c-lost' },
				author: 'user:sam',
				trust: 'instruction',
				at: at(1)
			})
		).rejects.toThrow('the commit failed');
		expect(flaky.takePublished()).toEqual({ messages: [], approvals: [] });
		fail = false;
		expect(flaky.messages(null, 10).items).toEqual([]);
	});

	it('keeps what several writes committed in feed order until it is taken', async () => {
		const first = await send('First', 1);
		const second = await send('Second', 2);
		await deliverOutbox(store, targets(3));
		await store.settle(first.id, { kind: 'answered', body: 'To the first' }, at(4));
		const { messages } = store.takePublished();
		expect(messages.map((message) => [message.body, message.status])).toEqual([
			['First', 'delivered'],
			['Second', 'delivered'],
			['First', 'thinking'],
			['Second', 'thinking'],
			['First', 'answered'],
			['To the first', 'delivered']
		]);
		const cursors = messages.map((message) => readFeedCursor(message.cursor, tag));
		expect(cursors.map((read) => read.ok && read.seq)).toEqual([1, 2, 3, 4, 5, 6]);
		expect(second.status).toBe('delivered');
	});

	it('never grows without bound when nothing takes it', async () => {
		await conversation(1);
		for (let i = 0; i < 200; i++) {
			const message = await send(`Question ${i}`, 10 + i);
			await store.settle(message.id, { kind: 'answered', body: 'Yes.' }, at(10 + i));
		}
		expect(store.takePublished().messages.length).toBeLessThanOrEqual(256);
	});

	it('writes no row to publish, and reads none to take', async () => {
		const message = await send('Create a public forum called Open Day');
		const before = storage.statements.length;
		store.takePublished();
		expect(storage.statements.length).toBe(before);
		await store.propose(
			message.id,
			[{ tool: 'create_forum', title: 'Open Day', visibility: 'public' }],
			false,
			at(2)
		);
		// The approval's view is built from the two rows the write already read back.
		const approvalReads = storage.statements
			.slice(before)
			.filter((statement) => /FROM approval\b/.test(statement.query));
		expect(approvalReads.map((statement) => statement.query.replace(/\s+/g, ' '))).toEqual([
			'SELECT * FROM approval WHERE id = ?'
		]);
	});
});
