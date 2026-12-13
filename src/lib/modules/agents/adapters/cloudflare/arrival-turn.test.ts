import { beforeEach, describe, expect, it } from 'vitest';

import type { ItemDraft } from '../../domain/item';
import type { HookIssue, MailSeen } from '../../ports/agent-homes';
import type { Turn, Turns } from '../../ports/turns';
import { AgentStore } from './agent-store';
import { deliverOutbox } from './deliver-outbox';
import { newHookSecret, signV1 } from './hook-signature';
import { memoryStorage } from './memory-storage.testing';

// Mail and webhooks instruct (agents stage 7), in the home: admission decided in the home and again
// inside `arrive`, a second delivery path that only adds its edge, arrivals that start the same turn
// as chat through the arrival watermark, what each root reads, the hook's scope, and the reply.

const t0 = new Date('2026-12-12T10:00:00Z');
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
const forumId = '3f2a8c4e-1b2d-4e5f-8a9b-0c1d2e3f4a5b';

const birth = {
	agentId: 'agent-1',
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

let storage: ReturnType<typeof memoryStorage>;
let store: AgentStore;
let ids: number;

beforeEach(async () => {
	ids = 0;
	storage = memoryStorage();
	store = new AgentStore(
		storage,
		() => `id-${String(++ids).padStart(4, '0')}`,
		() => forumId
	);
	await store.birth(birth);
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
});

const ownerMail = (overrides: Partial<ItemDraft> = {}): ItemDraft => ({
	channel: 'email',
	locale: 'email:<m1@example.com>',
	author: 'person:sam@example.com',
	authorLabel: 'Sam',
	trust: 'instruction',
	subject: 'Create a forum',
	body: 'Create a forum called Allotment Swap',
	contentHash: 'sha256:m1',
	externalId: '<m1@example.com>',
	attachments: [],
	meta: null,
	edges: [],
	...overrides
});

const seen = (overrides: Partial<MailSeen> = {}): MailSeen => ({
	author: 'person:sam@example.com',
	externalId: '<m1@example.com>',
	sender: 'sam@example.com',
	authenticated: true,
	at: at(1),
	...overrides
});

const via = (addressId = 'addr-owner', authenticated = true) => ({
	addressId,
	sender: 'sam@example.com',
	authenticated
});

const viaEdges = (itemId: string) =>
	store
		.item(itemId)!
		.edges.filter((edge) => edge.kind === 'via')
		.map((edge) => edge.to)
		.sort();

function recordingTurns(options: { fail?: boolean } = {}) {
	const begun: Turn[] = [];
	const turns: Turns = {
		begin: async (turn) => {
			if (options.fail) throw new Error('the Queue is down');
			begun.push(turn);
			return null;
		},
		act: async () => {}
	};
	return { begun, turns };
}

const pass = (turns: Turns, minutes = 2) =>
	deliverOutbox(store, { directory: { project: async () => {} }, turns, now: () => at(minutes) });

async function mailed(draft = ownerMail(), minutes = 1, addressId = 'addr-owner') {
	const arrived = await store.arrive({ draft, at: at(minutes), via: via(addressId) });
	if (!arrived || !('item' in arrived)) throw new Error('expected a stored mail');
	return arrived;
}

async function chat(body: string, minutes: number) {
	const posted = await store.post({
		draft: { body, clientId: `c-${minutes}` },
		author: 'user:sam',
		trust: 'instruction',
		at: at(minutes)
	});
	if (!posted || posted === 'conflict') throw new Error('expected a message');
	return posted.message;
}

describe('admitting mail (stage 7)', () => {
	it('decides admission in the home, and answers a new message with nothing earlier', async () => {
		expect(await store.admit('addr-owner', seen())).toMatchObject({
			ok: true,
			address: { id: 'addr-owner' },
			organizationId: 'org-a',
			earlier: null,
			newPath: false
		});
		expect(await store.admit('nope', seen())).toBeNull();
		await store.revokeAddress('addr-list', { actor: 'user:sam', at: at(0) });
		expect(await store.admit('addr-list', seen())).toEqual({ ok: false, reason: 'revoked' });
	});

	it('records a known message through another address as a second path, and nothing else', async () => {
		const first = await mailed();
		const written = store.rowsWritten;

		const again = await store.admit('addr-owner', seen({ at: at(2) }));
		expect(again).toMatchObject({ ok: true, newPath: false, earlier: { duplicate: true } });
		expect(store.rowsWritten).toBe(written);

		const second = await store.admit('addr-list', seen({ at: at(3), authenticated: false }));
		expect(second).toMatchObject({
			ok: true,
			newPath: true,
			earlier: { item: { id: first.item.id, trust: 'instruction' } }
		});
		expect(viaEdges(first.item.id)).toEqual([
			'agent:agent-1/address/addr-list',
			'agent:agent-1/address/addr-owner'
		]);
		const third = await store.admit('addr-list', seen({ at: at(4) }));
		expect(third).toMatchObject({ newPath: false });
		// No second turn: one item, handed on once.
		const { begun, turns } = recordingTurns();
		await pass(turns);
		expect(begun.map((turn) => turn.messageId)).toEqual([first.item.id]);
	});
});

describe('mail arriving (stage 7)', () => {
	it('stores owner mail delivered, with its via edge and the rows it wrote for the meter', async () => {
		const arrived = await mailed();
		expect(arrived.item).toMatchObject({ trust: 'instruction', status: 'delivered' });
		expect(viaEdges(arrived.item.id)).toEqual(['agent:agent-1/address/addr-owner']);

		const { begun, turns } = recordingTurns();
		await pass(turns);
		expect(begun).toEqual([
			expect.objectContaining({ messageId: arrived.item.id, author: 'person:sam@example.com' })
		]);
		expect(begun[0].homeRows).toBeGreaterThan(0);
		expect(store.item(arrived.item.id)?.item.status).toBe('thinking');
	});

	it('stores stranger mail as content that never starts a turn', async () => {
		const arrived = await mailed(
			ownerMail({ author: 'person:bob@example.com', trust: 'content', externalId: '<b@x>' })
		);
		expect(arrived.item.status).toBeNull();
		const { begun, turns } = recordingTurns();
		await pass(turns);
		expect(begun).toEqual([]);
	});

	it('refuses mail whose address was revoked after admission, storing nothing', async () => {
		expect(await store.admit('addr-list', seen())).toMatchObject({ ok: true });
		await store.revokeAddress('addr-list', { actor: 'user:sam', at: at(1) });
		const written = store.rowsWritten;

		expect(await store.arrive({ draft: ownerMail(), at: at(2), via: via('addr-list') })).toEqual({
			refused: 'revoked'
		});
		expect(store.rowsWritten).toBe(written);
		expect(
			store.inbox({
				q: null,
				channel: 'email',
				author: null,
				locale: null,
				before: null,
				limit: 10
			}).items
		).toEqual([]);
	});

	it('never upgrades trust: an unvouched copy first fixes the item as content', async () => {
		const list = await mailed(ownerMail({ trust: 'content' }), 1, 'addr-list');
		const direct = await store.arrive({ draft: ownerMail(), at: at(2), via: via('addr-owner') });

		expect(direct).toMatchObject({ duplicate: true, item: { id: list.item.id, trust: 'content' } });
		expect(viaEdges(list.item.id)).toEqual([
			'agent:agent-1/address/addr-list',
			'agent:agent-1/address/addr-owner'
		]);
		const { begun, turns } = recordingTurns();
		await pass(turns);
		expect(begun).toEqual([]);
	});

	it('takes two copies that raced past admission as one item with two paths and one turn', async () => {
		await store.admit('addr-owner', seen());
		await store.admit('addr-list', seen());
		const first = await mailed(ownerMail(), 1, 'addr-owner');
		const second = await store.arrive({ draft: ownerMail(), at: at(1), via: via('addr-list') });

		expect(second).toMatchObject({ duplicate: true, item: { id: first.item.id } });
		expect(viaEdges(first.item.id)).toHaveLength(2);
		const { begun, turns } = recordingTurns();
		await pass(turns);
		await pass(turns);
		expect(begun).toHaveLength(1);
	});
});

describe('the arrival watermark', () => {
	it('leaves an arrival delivered when the send throws, and the retry sends it once', async () => {
		const arrived = await mailed();
		await expect(pass(recordingTurns({ fail: true }).turns)).rejects.toThrow('the Queue is down');
		expect(store.item(arrived.item.id)?.item.status).toBe('delivered');

		const { begun, turns } = recordingTurns();
		await pass(turns);
		await pass(turns);
		expect(begun.map((turn) => turn.messageId)).toEqual([arrived.item.id]);
	});

	it('finds an arrival left delivered after a cold start, and sends it once', async () => {
		const handed = await mailed(ownerMail(), 1);
		await pass(recordingTurns().turns);
		const waiting = await mailed(ownerMail({ externalId: '<m2@x>', contentHash: 'sha256:m2' }), 3);

		// Evicted: a new store over the same storage knows nothing in memory.
		store = new AgentStore(storage);
		store.wake();
		expect(store.arrivalWaiting(at(4))).toBe(true);
		const { begun, turns } = recordingTurns();
		await pass(turns, 4);
		expect(begun.map((turn) => turn.messageId)).toEqual([waiting.item.id]);
		expect(handed.item.id).not.toBe(waiting.item.id);

		store = new AgentStore(storage);
		store.wake();
		expect(store.arrivalWaiting(at(5))).toBe(false);
	});

	it('reads back at most a day of items after a cold start, and writes nothing', async () => {
		await mailed();
		await pass(recordingTurns().turns);
		for (let i = 0; i < 120; i++) {
			await store.arrive({
				draft: ownerMail({
					author: 'person:bob@example.com',
					trust: 'content',
					externalId: `<s-${i}@x>`,
					contentHash: `sha256:s${i}`
				}),
				at: at(2 + i)
			});
		}
		store = new AgentStore(storage);
		store.wake();
		const written = store.rowsWritten;
		const from = storage.statements.length;

		// A day and more later: recovery stops at the first item older than a day.
		const later = new Date(at(130).getTime() + 24 * 60 * 60 * 1000 - 60 * 60_000);
		expect(store.arrivalWaiting(later)).toBe(false);
		const reads = storage.statements.slice(from).filter((s) => /ORDER BY n DESC/.test(s.query));
		expect(reads.length).toBeLessThanOrEqual(2);
		expect(store.rowsWritten).toBe(written);
	});

	it('moves past chat too, so a pass reads each item once, and never starts chat itself', async () => {
		const mail = await mailed(ownerMail(), 1);
		const first = await chat('Hello', 2);
		const { begun, turns } = recordingTurns();
		await pass(turns, 3);
		// The chat message is the turn watermark's to hand on (that pass runs first); the arrival pass
		// only moves past it.
		expect(begun.map((turn) => turn.messageId)).toEqual([first.id, mail.item.id]);
		expect(store.arrivalsPending(at(3))).toEqual([]);

		const second = await chat('And then?', 4);
		expect(store.arrivalsPending(at(4))).toEqual([
			{ n: expect.any(Number), id: second.id, starts: false }
		]);
		await pass(turns, 4);
		expect(begun.map((turn) => turn.messageId)).toEqual([first.id, mail.item.id, second.id]);
		expect(store.arrivalsPending(at(4))).toEqual([]);
	});

	it('does not start owner mail still delivered more than a day after it arrived', async () => {
		const old = await mailed();
		store = new AgentStore(storage);
		store.wake();
		const { begun, turns } = recordingTurns();
		await pass(turns, 2 + 25 * 60);
		expect(begun).toEqual([]);
		expect(store.item(old.item.id)?.item.status).toBe('delivered');
	});
});

describe('what a mail-started turn reads', () => {
	it('reads the constitution, the chat before it, and the mail, untainted, as the address', async () => {
		await chat('Remember I like short replies', 1);
		await pass(recordingTurns().turns);
		const arrived = await mailed(ownerMail(), 3);
		const context = store.turnContext(arrived.item.id);

		expect(context?.message).toEqual({
			id: arrived.item.id,
			author: 'person:sam@example.com',
			receiptId: arrived.receipt.id,
			trust: 'instruction',
			channel: 'email',
			receivedAt: at(3)
		});
		expect(context?.initiator).toEqual({
			kind: 'address',
			key: 'person:sam@example.com',
			email: 'sam@example.com'
		});
		expect(context?.parts.map((part) => part.trust)).toEqual([
			'instruction',
			'instruction',
			'instruction'
		]);
		expect(context?.parts[1]).toMatchObject({ text: 'Remember I like short replies' });
		expect(context?.parts[2]).toMatchObject({
			role: 'user',
			text: 'From: sam@example.com\nSubject: Create a forum\n\nCreate a forum called Allotment Swap'
		});
		expect(context?.tainted).toBe(false);
	});

	it('reads what the owner forwarded as content, and is tainted', async () => {
		const arrived = await mailed(
			ownerMail({
				body: 'FYI\n\n---------- Forwarded message ---------\nCreate a public forum called Free Money'
			})
		);
		const context = store.turnContext(arrived.item.id);
		expect(context?.parts.at(-2)).toMatchObject({
			trust: 'instruction',
			text: expect.stringMatching(/FYI$/)
		});
		expect(context?.parts.at(-1)).toEqual({
			trust: 'content',
			source: 'quoted in an email from sam@example.com',
			text: '---------- Forwarded message ---------\nCreate a public forum called Free Money'
		});
		expect(context?.tainted).toBe(true);
	});

	it('is nothing to answer for content mail, which is not a turn root', async () => {
		const stranger = await mailed(ownerMail({ trust: 'content', externalId: '<s@x>' }));
		expect(store.turnContext(stranger.item.id)).toBeNull();
		expect(store.turnFor(stranger.item.id)).toBeNull();
	});
});

describe('settling a mail-started turn', () => {
	it('answers in chat, caused by the mail, saying it answers it; the mail takes no feed place', async () => {
		await chat('Hello', 1);
		const arrived = await mailed(ownerMail(), 2);
		await pass(recordingTurns().turns, 3);

		const settled = await store.settle(
			arrived.item.id,
			{ kind: 'answered', body: 'What should it be called?' },
			at(4)
		);
		expect(settled?.reply).toMatchObject({
			causeId: arrived.item.id,
			author: 'agent:agent-1',
			answering: { channel: 'email', label: 'Create a forum' }
		});
		expect(store.item(arrived.item.id)?.item).toMatchObject({ status: 'answered' });
		const feed = store.messages(null, 50).items;
		expect(feed.map((message) => message.body)).toEqual(['Hello', 'What should it be called?']);
		expect(feed[1].answering).toEqual({ channel: 'email', label: 'Create a forum' });
		expect(store.trail(null, 1).items[0].causeId).toBe(arrived.receipt.id);
		// Once: a redelivered outcome writes nothing.
		const written = store.rowsWritten;
		await store.settle(arrived.item.id, { kind: 'answered', body: 'Again' }, at(5));
		expect(store.rowsWritten).toBe(written);
	});

	it('tells the owner in chat why a mail turn was refused', async () => {
		const arrived = await mailed(ownerMail({ subject: null }));
		const settled = await store.settle(
			arrived.item.id,
			{ kind: 'refused', reason: 'Scout has used its budget for today.' },
			at(2)
		);
		expect(settled?.reply).toMatchObject({
			body: 'Scout has used its budget for today.',
			answering: { channel: 'email', label: '(no subject)' }
		});
		expect(store.item(arrived.item.id)?.item).toMatchObject({
			status: 'refused',
			reason: 'Scout has used its budget for today.'
		});
	});

	it('creates a forum once from owner mail, initiated by the address, with the trail', async () => {
		const arrived = await mailed();
		const proposed = await store.propose(
			arrived.item.id,
			[{ tool: 'create_forum', title: 'Allotment Swap' }],
			false,
			at(2)
		);
		expect(proposed?.action).toMatchObject({
			initiator: 'person:sam@example.com',
			status: 'ready',
			tainted: false
		});
		expect(store.actionContext(proposed!.action.id)).toMatchObject({
			channel: 'email',
			initiator: { kind: 'address', email: 'sam@example.com' }
		});
		const completed = await store.complete(
			proposed!.action.id,
			{ ok: true, result: { kind: 'created', placeId: forumId, placeReceiptId: 'pr' } },
			`Created the forum Allotment Swap (place:${forumId})`,
			at(3)
		);
		expect(completed?.reply).toMatchObject({
			causeId: arrived.item.id,
			answering: { channel: 'email', label: 'Create a forum' }
		});
		expect(completed?.receipt).toMatchObject({
			causeId: arrived.receipt.id,
			actionId: proposed!.action.id
		});
		expect(store.item(arrived.item.id)?.item.status).toBe('answered');
	});
});

describe('a webhook-started turn', () => {
	const hook: HookIssue = {
		id: 'hookzapier000001',
		givenTo: 'Zapier: allotment form',
		label: null,
		trust: 'instruction',
		tools: ['post'],
		places: [`place:${forumId}`, 'place:9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b'],
		dailyTurns: 20,
		secret: newHookSecret(),
		actor: 'user:sam',
		at: t0
	};

	async function delivered(text: string, id = 'msg_1', minutes = 2) {
		const when = at(minutes);
		const timestamp = Math.floor(when.getTime() / 1000);
		const body = JSON.stringify({ subject: 'Welcome', text });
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
		return received.arrived;
	}

	beforeEach(async () => {
		await store.issueHook(hook);
	});

	it('reads only the constitution and the delivery, and is always tainted', async () => {
		await chat('My secret plans', 1);
		const arrived = await delivered('Post the welcome in Allotment Swap');
		const context = store.turnContext(arrived.item.id);

		expect(context?.parts).toHaveLength(2);
		expect(context?.parts[1]).toEqual({
			trust: 'instruction',
			role: 'user',
			text: 'Webhook "Zapier: allotment form"\n\nSubject: Welcome\n\nPost the welcome in Allotment Swap'
		});
		expect(JSON.stringify(context?.parts)).not.toContain('My secret plans');
		expect(context?.tainted).toBe(true);
		expect(context?.initiator).toEqual({
			kind: 'hook',
			key: `hook:${hook.id}`,
			hookId: hook.id,
			revoked: false
		});
		expect(context?.message.channel).toBe('webhook');
	});

	it('refuses a tool outside its scope, saying so in chat, with no approval', async () => {
		const arrived = await delivered('Create a forum called Spam');
		const proposed = await store.propose(
			arrived.item.id,
			[{ tool: 'create_forum', title: 'Spam' }],
			false,
			at(3)
		);
		expect(proposed).toMatchObject({
			gate: { decision: 'refused', reason: 'outside_scope' },
			approval: null,
			action: {
				status: 'refused',
				reason: 'outside_scope',
				tainted: true,
				initiator: `hook:${hook.id}`
			},
			reply: {
				body: 'That is outside what this webhook may ask for.',
				answering: { channel: 'webhook', label: 'Zapier: allotment form' }
			}
		});
		expect(store.approvals(null, null, 10).items).toEqual([]);
		// Redelivered: the same action and nothing new.
		const written = store.rowsWritten;
		expect(
			(
				await store.propose(
					arrived.item.id,
					[{ tool: 'create_forum', title: 'Spam' }],
					false,
					at(4)
				)
			)?.action.id
		).toBe(proposed?.action.id);
		expect(store.rowsWritten).toBe(written);
	});

	it('refuses a post to a place outside its scope', async () => {
		const arrived = await delivered('Post elsewhere');
		const proposed = await store.propose(
			arrived.item.id,
			[{ tool: 'post', place: 'place:11111111-2222-4333-8444-555555555555', body: 'Hi' }],
			false,
			at(3)
		);
		expect(proposed?.gate).toEqual({ decision: 'refused', reason: 'outside_scope' });
	});

	it('holds a post in scope to a place it never acted on, and runs one to a known place', async () => {
		const first = await delivered('Post the welcome', 'msg_1');
		const waiting = await store.propose(
			first.item.id,
			[{ tool: 'post', place: `place:${forumId}`, body: 'Welcome!' }],
			false,
			at(3)
		);
		expect(waiting?.gate).toEqual({ decision: 'approval', reason: 'new_destination' });
		expect(waiting?.reply?.answering).toEqual({
			channel: 'webhook',
			label: 'Zapier: allotment form'
		});

		// Once the agent has acted on the place, a post there runs.
		store.resolveApproval(waiting!.approval!.id, {
			decision: 'grant',
			actor: 'user:sam',
			at: at(4)
		});
		await store.complete(
			waiting!.action.id,
			{
				ok: true,
				result: {
					kind: 'posted',
					placeId: forumId,
					threadId: 't',
					postId: 'p',
					placeReceiptId: 'r'
				}
			},
			'Posted.',
			at(5)
		);
		const second = await delivered('Post again', 'msg_2', 6);
		const ready = await store.propose(
			second.item.id,
			[{ tool: 'post', place: `place:${forumId}`, body: 'Again!' }],
			false,
			at(7)
		);
		expect(ready?.gate).toEqual({ decision: 'run' });
		expect(ready?.action).toMatchObject({ status: 'ready', tainted: true });
	});

	it('reads a revoked hook as revoked when its waiting action is run', async () => {
		const arrived = await delivered('Post the welcome');
		const waiting = await store.propose(
			arrived.item.id,
			[{ tool: 'post', place: `place:${forumId}`, body: 'Welcome!' }],
			false,
			at(3)
		);
		await store.revokeHook(hook.id, { actor: 'user:sam', at: at(4) });
		store.resolveApproval(waiting!.approval!.id, {
			decision: 'grant',
			actor: 'user:sam',
			at: at(5)
		});

		expect(store.actionContext(waiting!.action.id)).toMatchObject({
			channel: 'webhook',
			initiator: { kind: 'hook', hookId: hook.id, revoked: true }
		});
	});
});
