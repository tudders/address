import { describe, expect, it } from 'vitest';

import {
	AgentNotFoundError,
	ClientIdConflictError,
	HomeUnavailableError,
	InvalidMessageError
} from '../domain/errors';
import { chainReceipt } from '../domain/receipt';
import type { AgentHomes, HomeKey, HomePost } from '../ports/agent-homes';
import type { AgentsDependencies } from './dependencies';
import {
	directoryNotRead,
	inboxNotUsed,
	ownerCheck,
	routesNotUsed,
	testIds
} from './not-used.testing';
import { openHome } from './open-home';
import { sendMessage } from './send-message';

const at = new Date('2026-12-09T10:00:00Z');

const scout = { agentId: 'agent-1', address: 'agent:agent-1', organizationId: 'org-a' } as const;
const owned = ownerCheck(scout);

function world(options: { homeFails?: 'unreachable' | 'conflict' } = {}) {
	const posts: { key: HomeKey; post: HomePost }[] = [];
	const reads: { key: HomeKey; after: string | null; limit: number }[] = [];

	const homes: AgentHomes = {
		birth: async () => {
			throw new Error('Not used.');
		},
		profile: async () => {
			throw new Error('Not used.');
		},
		amend: async () => {
			throw new Error('Not used.');
		},
		trail: async () => ({ items: [], next: null }),
		async messages(key, after, limit) {
			owned(key);
			reads.push({ key, after, limit });
			return { items: [], next: null };
		},
		async post(key, post) {
			owned(key);
			if (options.homeFails === 'unreachable') throw new Error('object unreachable');
			if (options.homeFails === 'conflict') throw new ClientIdConflictError();
			posts.push({ key, post });
			return {
				message: {
					id: 'm1',
					agent: scout.address,
					author: post.author,
					body: post.draft.body,
					createdAt: post.at,
					causeId: null,
					answering: null,
					status: 'delivered',
					reason: null,
					clientId: post.draft.clientId,
					cursor: 'c1'
				},
				receipt: chainReceipt(
					{
						actor: post.author,
						verb: 'post',
						target: 'agent:scout/message/m1',
						targetVersion: 1,
						result: 'ok',
						contentHash: 'sha256:test'
					},
					{ id: 'r1', occurredAt: post.at, cause: null }
				)
			};
		},
		...inboxNotUsed
	};

	const deps: AgentsDependencies = {
		// No directory read on the way to the home (stage 4): the home checks ownership.
		directory: directoryNotRead,
		homes,
		routes: routesNotUsed,
		...testIds(),
		now: () => at
	};
	return { deps, posts, reads };
}

const caller = { organizationId: 'org-a', userId: 'user-9', agentId: 'agent-1' };

describe('sending a message to an agent', () => {
	it('stores it in the home as the caller, trimmed, as an instruction, and answers with the message and receipt', async () => {
		const { deps, posts } = world();

		const result = await sendMessage(deps, { ...caller, body: '  Hello  ', clientId: 'c-1' });

		expect(posts).toEqual([
			{
				key: { agentId: 'agent-1', organizationId: 'org-a' },
				post: {
					draft: { body: 'Hello', clientId: 'c-1' },
					author: 'user:user-9',
					trust: 'instruction',
					at
				}
			}
		]);
		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.message).toMatchObject({ body: 'Hello', status: 'delivered' });
		expect(result.value.receipt).toMatchObject({ verb: 'post', actor: 'user:user-9' });
	});

	it('answers not found for another organisation, exactly as for no agent, from the home', async () => {
		const { deps, posts } = world();

		const elsewhere = await sendMessage(deps, {
			...caller,
			organizationId: 'org-b',
			body: 'hi',
			clientId: 'c-1'
		});
		const missing = await sendMessage(deps, {
			...caller,
			agentId: 'nobody',
			body: 'hi',
			clientId: 'c-1'
		});

		expect(elsewhere).toEqual({ ok: false, error: expect.any(AgentNotFoundError) });
		expect(missing).toEqual(elsewhere);
		expect(posts).toEqual([]);
	});

	it('refuses an empty message before looking anything up', async () => {
		const { deps, posts } = world();

		expect(await sendMessage(deps, { ...caller, body: '  ', clientId: 'c-1' })).toEqual({
			ok: false,
			error: expect.any(InvalidMessageError)
		});
		expect(posts).toEqual([]);
	});

	it('passes a clientId conflict through as itself', async () => {
		const { deps } = world({ homeFails: 'conflict' });

		expect(await sendMessage(deps, { ...caller, body: 'hi', clientId: 'c-1' })).toEqual({
			ok: false,
			error: expect.any(ClientIdConflictError)
		});
	});

	it('reports an unreachable home as transient', async () => {
		const { deps } = world({ homeFails: 'unreachable' });

		expect(await sendMessage(deps, { ...caller, body: 'hi', clientId: 'c-1' })).toEqual({
			ok: false,
			error: expect.any(HomeUnavailableError)
		});
	});
});

describe("reading an agent's messages", () => {
	it('reads the change feed after a cursor, with the page limit applied', async () => {
		const { deps, reads } = world();
		const home = openHome(deps, { organizationId: 'org-a', agentId: 'agent-1' });

		await home.messages('c9', 5000);
		await home.messages();

		const key = { agentId: 'agent-1', organizationId: 'org-a' };
		expect(reads).toEqual([
			{ key, after: 'c9', limit: 200 },
			{ key, after: null, limit: 50 }
		]);
	});

	it("refuses another organisation's reads at the home, and opening reads nothing", async () => {
		const { deps, reads } = world();
		const home = openHome(deps, { organizationId: 'org-b', agentId: 'agent-1' });

		await expect(home.messages()).rejects.toBeInstanceOf(AgentNotFoundError);
		expect(reads).toEqual([]);
	});
});
