import { describe, expect, it } from 'vitest';

import type { ItemDraft } from '../../domain/item';
import { AgentStore } from './agent-store';
import { deliverOutbox } from './deliver-outbox';
import { memoryStorage } from './memory-storage.testing';

// What a turn reads, pinned across the scan budget's fix 1 (docs/architecture/scan-budget.md): the
// chat history a turn reads moved from a walk of every item (`channel = 'chat'`) to the chat
// locale's index. The snapshot beside this file was written by the code before that change, from a
// home whose recent items are mostly mail, with owner chat, stranger mail, owner mail, a tainted
// turn, and a proposed action. Every turn's context, taint, and settled reply must stay the same.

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

const strangerMail = (i: number): ItemDraft => ({
	channel: 'email',
	locale: `email:<thread-${Math.floor(i / 3)}@example.com>`,
	author: `person:grower${i % 5}@example.com`,
	authorLabel: `Grower ${i % 5}`,
	trust: 'content',
	subject: `Swap ${Math.floor(i / 3)}`,
	body: `Spare seedlings from bed ${i}?`,
	contentHash: `sha256:mail-${i}`,
	externalId: `<m-${i}@example.com>`,
	attachments: [],
	meta: null,
	edges: [{ kind: 'sent-to', to: 'agent:agent-1' }]
});

const ownerMail = (i: number): ItemDraft => ({
	channel: 'email',
	locale: `email:<owner-${i}@example.com>`,
	author: 'person:sam@example.com',
	authorLabel: 'Sam',
	trust: 'instruction',
	subject: `Plan ${i}`,
	body: `Please look at bed ${i}.\n\n> On Monday, a grower wrote:\n> bed ${i} is free`,
	contentHash: `sha256:owner-${i}`,
	externalId: `<o-${i}@example.com>`,
	attachments: [],
	meta: null,
	edges: []
});

const stub = (minutes: number) => ({
	directory: { project: async () => {} },
	turns: { begin: async () => null, act: async () => {} },
	now: () => at(minutes)
});

/**
 * Builds the history and answers every turn root, recording what each turn read (its context, less
 * the meter), and what settling or proposing wrote back.
 */
async function mixedHistory() {
	let ids = 0;
	const store = new AgentStore(
		memoryStorage(),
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

	const turns: unknown[] = [];
	const record = (id: string, minute: number) => {
		const context = store.turnContext(id);
		if (!context) throw new Error(`no context for ${id}`);
		const { agent, message, initiator, parts, tainted, action } = context;
		turns.push({ minute, agent, message, initiator, parts, tainted, action });
	};
	const answer = async (id: string, minute: number, body: string) => {
		await deliverOutbox(store, stub(minute));
		record(id, minute);
		const settled = await store.settle(id, { kind: 'answered', body }, at(minute + 1));
		turns.push({ settled: { message: settled?.message, reply: settled?.reply } });
	};

	let mail = 0;
	for (let minute = 1; minute <= 240; minute++) {
		// Mostly mail: a chat turn every 12 minutes, owner mail every 30, stranger mail otherwise.
		if (minute % 12 === 0) {
			const posted = await store.post({
				draft: { body: `What about bed ${minute}?`, clientId: `c-${minute}` },
				author: 'user:sam',
				trust: 'instruction',
				at: at(minute)
			});
			if (!posted || posted === 'conflict') throw new Error('expected a post');
			if (minute % 60 === 0) {
				// A turn that proposes an action after reading mail: tainted, so it waits.
				await deliverOutbox(store, stub(minute));
				record(posted.message.id, minute);
				const proposed = await store.propose(
					posted.message.id,
					[{ tool: 'create_forum', title: `Swap ${minute}` }],
					false,
					at(minute + 1)
				);
				turns.push({ proposed: { action: proposed?.action, approval: proposed?.approval } });
			} else {
				await answer(posted.message.id, minute, `Bed ${minute} is fine.`);
			}
		} else if (minute % 30 === 5) {
			const arrived = await store.arrive({
				draft: ownerMail(minute),
				at: at(minute),
				via: { addressId: 'addr-owner', sender: 'sam@example.com', authenticated: true }
			});
			if (!arrived || !('item' in arrived)) throw new Error('expected owner mail');
			await answer(arrived.item.id, minute, `Looked at bed ${minute}.`);
		} else {
			const draft = strangerMail(mail++);
			await store.arrive({
				draft,
				at: at(minute),
				via: { addressId: 'addr-list', sender: draft.author.slice(7), authenticated: true }
			});
		}
	}
	return turns;
}

describe('what a turn reads in a home that mostly gets mail', () => {
	it('is the same context, taint, and reply as before the chat history read its index', async () => {
		const turns = await mixedHistory();
		expect(turns.length).toBeGreaterThan(40);
		await expect(JSON.stringify(turns, null, '\t')).toMatchFileSnapshot(
			'./__snapshots__/turn-context.mixed.json'
		);
	});
});
