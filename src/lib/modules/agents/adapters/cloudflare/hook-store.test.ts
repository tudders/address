import { beforeEach, describe, expect, it } from 'vitest';

import { itemIdOf } from '../../domain/item';
import type { HookIssue } from '../../ports/agent-homes';
import { AgentStore } from './agent-store';
import { newHookSecret, signV1 } from './hook-signature';
import { memoryStorage } from './memory-storage.testing';

// Issued hooks in the home (agents stage 7): issued and revoked one at a time with receipts, listed
// without secrets, and a delivery verified and stored in one call, with its trust, scope, and cap.

const t0 = new Date('2026-12-12T10:00:00Z');
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
const seconds = (date: Date) => Math.floor(date.getTime() / 1000);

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

beforeEach(async () => {
	storage = memoryStorage();
	store = new AgentStore(storage);
	await store.birth(birth);
});

function issue(overrides: Partial<HookIssue> = {}): HookIssue {
	return {
		id: 'hookcontent00001',
		givenTo: 'Contact form',
		label: null,
		trust: 'content',
		tools: [],
		places: [],
		dailyTurns: null,
		secret: newHookSecret(),
		actor: 'user:sam',
		at: at(0),
		...overrides
	};
}

const zapier = (overrides: Partial<HookIssue> = {}) =>
	issue({
		id: 'hookzapier000001',
		givenTo: 'Zapier: allotment form',
		trust: 'instruction',
		tools: ['post'],
		places: ['place:allotment-swap'],
		dailyTurns: 20,
		...overrides
	});

/** Signs and delivers `body` to the hook, at `when`, checked against the home's clock `now`. */
async function deliver(
	hook: Pick<HookIssue, 'id' | 'secret'>,
	body: string,
	options: { id?: string; when?: Date; now?: Date; secret?: string } = {}
) {
	const when = options.when ?? at(1);
	const id = options.id ?? 'msg_1';
	const timestamp = seconds(when);
	const signature = await signV1(options.secret ?? hook.secret, id, timestamp, body);
	return store.receiveHook(
		{
			hookId: hook.id,
			delivery: { scheme: 'v1', id, timestamp, signatures: [signature], body },
			at: when
		},
		options.now ?? when
	);
}

const welcome = JSON.stringify({
	subject: 'Welcome',
	text: 'Post "Welcome to Allotment Swap!" in Allotment Swap',
	source: 'zapier'
});

describe('issuing a hook', () => {
	it('records a content hook with a grant receipt whose hash is the secret’s, once', async () => {
		const request = issue();
		const issued = await store.issueHook(request);

		expect(issued).toMatchObject({
			secret: request.secret,
			hook: {
				id: request.id,
				givenTo: 'Contact form',
				trust: 'content',
				scope: null,
				dailyTurns: null,
				scheme: 'v1',
				revokedAt: null
			},
			receipt: {
				actor: 'user:sam',
				verb: 'grant',
				target: `agent:agent-1/hook/${request.id}`,
				result: 'ok'
			}
		});
		expect(issued?.receipt.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(issued?.receipt.contentHash).not.toContain(request.secret);
		expect(await store.issueHook(request)).toEqual(issued);
		expect(store.trail(null, 10).items.filter((r) => r.verb === 'grant')).toHaveLength(2); // + birth address
	});

	it('records an instruction hook with its scope and cap', async () => {
		const issued = await store.issueHook(zapier());
		expect(issued?.hook).toMatchObject({
			trust: 'instruction',
			scope: { tools: ['post'], places: ['place:allotment-swap'] },
			dailyTurns: 20
		});
	});

	it('lists hooks newest first with no secret, and what each did today', async () => {
		const content = issue();
		const instruction = zapier({ at: at(1) });
		await store.issueHook(content);
		await store.issueHook(instruction);
		await deliver(instruction, welcome, { when: at(2) });

		const page = store.hooks(null, 1, at(3));
		expect(page.items.map((hook) => hook.id)).toEqual([instruction.id]);
		expect(page.items[0]).toMatchObject({ turnsToday: 1, lastDeliveryAt: at(2) });
		expect(JSON.stringify(page)).not.toContain(instruction.secret);
		const rest = store.hooks(page.next, 10, at(3));
		expect(rest.items.map((hook) => hook.id)).toEqual([content.id]);
		expect(rest.items[0]).toMatchObject({ turnsToday: 0, lastDeliveryAt: null });
	});
});

describe('revoking a hook', () => {
	it('revokes once with a receipt, keeps its items, and leaves other hooks working', async () => {
		const first = issue();
		const second = issue({ id: 'hookcontent00002', givenTo: 'Other form' });
		await store.issueHook(first);
		await store.issueHook(second);
		const stored = await deliver(first, welcome);

		const revoked = await store.revokeHook(first.id, { actor: 'user:sam', at: at(5) });
		expect(revoked).toMatchObject({
			hook: { id: first.id, revokedAt: at(5) },
			receipt: { verb: 'revoke', target: `agent:agent-1/hook/${first.id}`, actor: 'user:sam' }
		});
		expect(await store.revokeHook(first.id, { actor: 'user:sam', at: at(6) })).toMatchObject({
			receipt: null
		});
		expect(await store.revokeHook('nope', { actor: 'user:sam', at: at(6) })).toBeNull();

		expect(await deliver(first, welcome, { id: 'msg_2', when: at(7) })).toEqual({
			ok: false,
			reason: 'hook_revoked'
		});
		expect(store.item(stored.ok ? stored.arrived.item.id : '')).not.toBeNull();
		expect(await deliver(second, welcome, { id: 'msg_3', when: at(7) })).toMatchObject({
			ok: true
		});
	});
});

describe('a delivery to a hook', () => {
	it('stores a content delivery as content by the hook, starting nothing', async () => {
		const hook = issue();
		await store.issueHook(hook);
		const received = await deliver(hook, JSON.stringify({ text: 'Create a forum called Spam' }));

		expect(received).toMatchObject({
			ok: true,
			capped: false,
			hook: { id: hook.id, trust: 'content' },
			arrived: {
				duplicate: false,
				item: {
					id: await itemIdOf(`hook:${hook.id}`, 'msg_1'),
					channel: 'webhook',
					author: `hook:${hook.id}`,
					locale: `hook:${hook.id}`,
					trust: 'content',
					status: null,
					externalId: 'msg_1'
				},
				receipt: { actor: `hook:${hook.id}`, verb: 'post' }
			}
		});
		expect(store.arrivalsPending(at(2)).filter((row) => row.starts)).toEqual([]);
	});

	it('stores an instruction delivery delivered, ready to start its turn, with the source in meta', async () => {
		const hook = zapier();
		await store.issueHook(hook);
		const received = await deliver(hook, welcome);
		if (!received.ok) throw new Error('expected a stored delivery');

		expect(received.arrived.item).toMatchObject({
			trust: 'instruction',
			status: 'delivered',
			subject: 'Welcome',
			meta: { source: 'zapier' }
		});
		expect(store.arrivalsPending(at(2))).toEqual([
			{ n: expect.any(Number), id: received.arrived.item.id, starts: true }
		]);
		// The hook's entity is labelled with who it was given to.
		expect(store.item(received.arrived.item.id)?.entities).toContainEqual(
			expect.objectContaining({ key: `hook:${hook.id}`, label: 'Zapier: allotment form' })
		);
	});

	it('answers the same delivery again, or a retry with a new timestamp, as the same item', async () => {
		const hook = zapier();
		await store.issueHook(hook);
		const first = await deliver(hook, welcome);
		const written = store.rowsWritten;

		const replay = await deliver(hook, welcome);
		const retry = await deliver(hook, welcome, { when: at(3) });
		for (const again of [replay, retry]) {
			expect(again).toMatchObject({
				ok: true,
				capped: false,
				arrived: { duplicate: true, item: { id: first.ok && first.arrived.item.id } }
			});
		}
		expect(store.rowsWritten).toBe(written);
	});

	it('refuses the same webhook-id with other bytes as a conflict, storing nothing', async () => {
		const hook = zapier();
		await store.issueHook(hook);
		await deliver(hook, welcome);
		const written = store.rowsWritten;
		expect(await deliver(hook, JSON.stringify({ text: 'Something else' }))).toEqual({
			ok: false,
			reason: 'conflict'
		});
		expect(store.rowsWritten).toBe(written);
	});

	it.each([
		['an unknown hook', 'hook_not_found'],
		['the legacy id at an issued URL', 'hook_not_found'],
		['a stale timestamp', 'stale_signature'],
		['a timestamp from the future', 'stale_signature'],
		["another hook's secret", 'invalid_signature'],
		['the legacy scheme at an issued URL', 'invalid_signature'],
		['an empty body', 'invalid_arrival']
	])('refuses %s, storing nothing', async (name, reason) => {
		const hook = zapier();
		await store.issueHook(hook);
		const written = store.rowsWritten;
		const received = await (async () => {
			switch (name) {
				case 'an unknown hook':
					return deliver({ ...hook, id: 'nohooknohook0000' }, welcome);
				case 'the legacy id at an issued URL':
					return deliver({ ...hook, id: 'legacy' }, welcome);
				case 'a stale timestamp':
					return deliver(hook, welcome, { when: at(1), now: at(7) });
				case 'a timestamp from the future':
					return deliver(hook, welcome, { when: at(7), now: at(1) });
				case "another hook's secret":
					return deliver(hook, welcome, { secret: newHookSecret() });
				case 'the legacy scheme at an issued URL':
					return store.receiveHook(
						{
							hookId: hook.id,
							delivery: { scheme: 'legacy', signature: 'aa', body: welcome },
							at: at(1)
						},
						at(1)
					);
				default:
					return deliver(hook, '   ');
			}
		})();
		expect(received).toEqual({ ok: false, reason });
		expect(store.rowsWritten).toBe(written);
	});

	it('is refused for a home that was never born', async () => {
		const unborn = new AgentStore(memoryStorage());
		unborn.migrate(); // a schema and no profile: the Durable Object answers before this
		expect(
			await unborn.receiveHook(
				{ hookId: 'h', delivery: { scheme: 'legacy', signature: 'aa', body: 'x' }, at: at(1) },
				at(1)
			)
		).toEqual({ ok: false, reason: 'hook_not_found' });
	});
});

describe("an instruction hook's daily cap", () => {
	it('stores a delivery over the cap refused, starting nothing, until the next UTC day', async () => {
		const hook = zapier({ dailyTurns: 2 });
		await store.issueHook(hook);
		const body = (n: number) => JSON.stringify({ text: `Post number ${n}` });

		const first = await deliver(hook, body(1), { id: 'd1', when: at(1) });
		const second = await deliver(hook, body(2), { id: 'd2', when: at(2) });
		const third = await deliver(hook, body(3), { id: 'd3', when: at(3) });
		const fourth = await deliver(hook, body(4), { id: 'd4', when: at(4) });

		expect([first, second].map((r) => r.ok && [r.capped, r.arrived.item.status])).toEqual([
			[false, 'delivered'],
			[false, 'delivered']
		]);
		for (const over of [third, fourth]) {
			expect(over).toMatchObject({
				ok: true,
				capped: true,
				arrived: {
					item: { status: 'refused', reason: 'This webhook has started its 2 turns for today.' }
				}
			});
		}
		expect(store.arrivalsPending(at(5)).filter((row) => row.starts)).toHaveLength(2);
		expect(store.hooks(null, 10, at(5)).items[0].turnsToday).toBe(2);

		// A redelivery of a capped one is the same item, and not capped again.
		expect(await deliver(hook, body(3), { id: 'd3', when: at(6) })).toMatchObject({
			capped: false,
			arrived: { duplicate: true }
		});

		const tomorrow = new Date('2026-12-13T00:00:30Z');
		const next = await deliver(hook, body(5), { id: 'd5', when: tomorrow });
		expect(next).toMatchObject({ capped: false, arrived: { item: { status: 'delivered' } } });
	});

	it('counts a turn that was started and then refused', async () => {
		const hook = zapier({ dailyTurns: 1 });
		await store.issueHook(hook);
		const first = await deliver(hook, welcome, { id: 'd1' });
		if (!first.ok) throw new Error('expected a stored delivery');
		await store.settle(first.arrived.item.id, { kind: 'refused', reason: 'Out of budget.' }, at(2));

		expect(
			await deliver(hook, JSON.stringify({ text: 'again' }), { id: 'd2', when: at(3) })
		).toMatchObject({ capped: true });
	});
});
