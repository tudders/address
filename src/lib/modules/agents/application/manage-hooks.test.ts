import { describe, expect, it } from 'vitest';

import {
	AgentNotFoundError,
	HomeUnavailableError,
	HookNotFoundError,
	InvalidHookRequestError
} from '../domain/errors';
import type { IssuedHook } from '../domain/hook';
import { chainReceipt } from '../domain/receipt';
import type { AgentHomes, HookIssue } from '../ports/agent-homes';
import type { AgentsDependencies } from './dependencies';
import { issueHook, revokeHook, type HookPlaces } from './manage-hooks';
import {
	directoryNotRead,
	inboxNotUsed,
	ownerCheck,
	routesNotUsed,
	testIds
} from './not-used.testing';

// Issuing and revoking webhooks (stage 7): what the use case decides before the home records it.
// Who may (an admin) is checked at the route; `agents-hooks-api.test.ts` proves it.

const at = new Date('2026-12-12T10:00:00Z');
const scout = { agentId: 'agent-1', organizationId: 'org-a' } as const;
const owned = ownerCheck(scout);

function receipt(verb: 'grant' | 'revoke', actor: string) {
	return chainReceipt(
		{
			actor,
			verb,
			target: 'agent:agent-1/hook/x',
			targetVersion: 1,
			result: 'ok',
			contentHash: 'sha256:test'
		},
		{ id: `${verb}-1`, occurredAt: at, cause: null }
	);
}

/** The organisation's places by label, as the places module would resolve them. */
const allotment: HookPlaces = {
	async resolve(organizationId, place) {
		if (organizationId !== scout.organizationId) return null;
		const ids: Record<string, string> = {
			'allotment-swap': 'p-swap',
			'place:p-swap': 'p-swap',
			'seed-library': 'p-seeds'
		};
		return ids[place] ?? null;
	}
};

function world() {
	const issues: HookIssue[] = [];
	const hooks = new Map<string, IssuedHook>();
	const homes = {
		...inboxNotUsed,
		async issueHook(key, issue) {
			owned(key);
			issues.push(issue);
			const hook: IssuedHook = {
				id: issue.id,
				givenTo: issue.givenTo,
				label: issue.label,
				trust: issue.trust,
				scope: issue.trust === 'instruction' ? { tools: issue.tools, places: issue.places } : null,
				dailyTurns: issue.dailyTurns,
				scheme: 'v1',
				issuedAt: issue.at,
				revokedAt: null
			};
			hooks.set(hook.id, hook);
			return { hook, secret: issue.secret, receipt: receipt('grant', issue.actor) };
		},
		async revokeHook(key, hookId, change) {
			owned(key);
			const hook = hooks.get(hookId);
			if (!hook) throw new HookNotFoundError();
			if (hook.revokedAt) return { hook, receipt: null };
			const revoked = { ...hook, revokedAt: change.at };
			hooks.set(hookId, revoked);
			return { hook: revoked, receipt: receipt('revoke', change.actor) };
		}
	} as AgentHomes;
	const deps: AgentsDependencies & { places: HookPlaces } = {
		directory: directoryNotRead,
		homes,
		routes: routesNotUsed,
		...testIds(),
		now: () => at,
		places: allotment
	};
	return { deps, issues };
}

const admin = { ...scout, userId: 'sam' };

describe('issuing a hook', () => {
	it('issues a content hook by default, with a fresh id and a whsec_ secret, once', async () => {
		const { deps, issues } = world();
		const result = await issueHook(deps, { ...admin, givenTo: 'Contact form' });
		if (!result.ok) throw result.error;

		expect(result.value.hook).toMatchObject({
			givenTo: 'Contact form',
			trust: 'content',
			scope: null,
			dailyTurns: null
		});
		expect(result.value.secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
		expect(result.value.receipt).toMatchObject({ verb: 'grant', actor: 'user:sam' });
		expect(issues[0]).toMatchObject({ actor: 'user:sam', at, tools: [], places: [] });
		expect(issues[0].id).toMatch(/^[a-z0-9]{16}$/);
	});

	it('gives every hook its own id and secret', async () => {
		const { deps } = world();
		const one = await issueHook(deps, { ...admin, givenTo: 'One' });
		const two = await issueHook(deps, { ...admin, givenTo: 'Two' });
		if (!one.ok || !two.ok) throw new Error('Both should be issued.');
		expect(one.value.hook.id).not.toBe(two.value.hook.id);
		expect(one.value.secret).not.toBe(two.value.secret);
	});

	it("resolves an instruction hook's places to the organisation's own place ids", async () => {
		const { deps, issues } = world();
		const result = await issueHook(deps, {
			...admin,
			givenTo: 'Zapier: allotment form',
			trust: 'instruction',
			tools: ['post'],
			places: ['allotment-swap', 'place:p-swap', 'seed-library']
		});
		expect(result).toMatchObject({
			ok: true,
			value: {
				hook: {
					trust: 'instruction',
					scope: { tools: ['post'], places: ['place:p-swap', 'place:p-seeds'] },
					dailyTurns: 20
				}
			}
		});
		expect(issues[0].places).toEqual(['place:p-swap', 'place:p-seeds']);
	});

	it('refuses invalid_hook, storing nothing, for a scope it cannot keep', async () => {
		for (const input of [
			{ givenTo: 'Zapier', trust: 'instruction' },
			{ givenTo: 'Zapier', trust: 'instruction', tools: ['post'] },
			{ givenTo: 'Zapier', trust: 'instruction', tools: ['post'], places: ['nowhere'] },
			{ givenTo: 'Zapier', trust: 'instruction', tools: ['delete_everything'] },
			{ givenTo: '' }
		]) {
			const { deps, issues } = world();
			const result = await issueHook(deps, { ...admin, ...input });
			expect(result.ok === false && result.error).toBeInstanceOf(InvalidHookRequestError);
			expect(issues).toEqual([]);
		}
	});

	it('names the place it could not find', async () => {
		const { deps } = world();
		const result = await issueHook(deps, {
			...admin,
			givenTo: 'Zapier',
			trust: 'instruction',
			tools: ['post'],
			places: ['allotment-swap', 'nowhere']
		});
		expect(result.ok === false && result.error.message).toBe(
			'No place called nowhere in this organisation.'
		);
	});

	it("never resolves a place in another organisation's name", async () => {
		const { deps } = world();
		const result = await issueHook(deps, {
			...admin,
			organizationId: 'org-b',
			givenTo: 'Zapier',
			trust: 'instruction',
			tools: ['post'],
			places: ['allotment-swap']
		});
		expect(result.ok === false && result.error).toBeInstanceOf(InvalidHookRequestError);
	});

	it("answers not found for another organisation's agent", async () => {
		const { deps } = world();
		const result = await issueHook(deps, { ...admin, organizationId: 'org-b', givenTo: 'X' });
		expect(result.ok === false && result.error).toBeInstanceOf(AgentNotFoundError);
	});
});

describe('revoking a hook', () => {
	it('revokes once with a receipt by the admin, and a second time with none', async () => {
		const { deps } = world();
		const issued = await issueHook(deps, { ...admin, givenTo: 'Zapier' });
		if (!issued.ok) throw issued.error;
		const hookId = issued.value.hook.id;

		const first = await revokeHook(deps, { ...admin, hookId });
		expect(first).toMatchObject({
			ok: true,
			value: { hook: { revokedAt: at }, receipt: { verb: 'revoke', actor: 'user:sam' } }
		});
		expect(await revokeHook(deps, { ...admin, hookId })).toMatchObject({
			ok: true,
			value: { receipt: null }
		});
	});

	it('is not found for an unknown hook, and unavailable when the home throws', async () => {
		const { deps } = world();
		const unknown = await revokeHook(deps, { ...admin, hookId: 'nope' });
		expect(unknown.ok === false && unknown.error).toBeInstanceOf(HookNotFoundError);

		const broken = await revokeHook(
			{
				...deps,
				homes: {
					...deps.homes,
					revokeHook: async () => {
						throw new Error('gone away');
					}
				}
			},
			{ ...admin, hookId: 'x' }
		);
		expect(broken.ok === false && broken.error).toBeInstanceOf(HomeUnavailableError);
	});
});
