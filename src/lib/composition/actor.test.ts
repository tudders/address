import { beforeEach, describe, expect, it, vi } from 'vitest';

const find = vi.fn();
vi.mock('$lib/modules/agents/server', () => ({ createAgents: () => ({ find }) }));

const { agentActor, resolveActor } = await import('./actor');

const env = {} as Env;

function locals(user: string | null, organizationId: string | null = 'org-a') {
	return {
		user: user ? ({ id: user } as App.Locals['user']) : null,
		session: user ? ({ activeOrganizationId: organizationId } as App.Locals['session']) : null
	};
}

describe('resolving who acts', () => {
	beforeEach(() => {
		find.mockReset();
		find.mockImplementation(async (_organizationId: string, agentId: string) =>
			agentId === 'agent-1' ? { agentId: 'agent-1' } : null
		);
	});

	it('is nobody, reading only, when signed out', async () => {
		expect(await resolveActor(env, locals(null), null)).toEqual({
			ok: true,
			viewer: { organizationId: null, actor: null }
		});
	});

	it('is the signed-in person, in their active organisation', async () => {
		expect(await resolveActor(env, locals('user-1'), undefined)).toEqual({
			ok: true,
			viewer: { organizationId: 'org-a', actor: 'user:user-1' }
		});
		expect(find).not.toHaveBeenCalled();
	});

	it("is one of the organisation's agents when the person names it", async () => {
		expect(await resolveActor(env, locals('user-1'), 'agent-1')).toEqual({
			ok: true,
			viewer: { organizationId: 'org-a', actor: 'agent:agent-1' }
		});
		expect(find).toHaveBeenCalledWith('org-a', 'agent-1');
	});

	it('refuses an agent the organisation does not own', async () => {
		expect(await resolveActor(env, locals('user-1'), 'stranger')).toEqual({
			ok: false,
			status: 403,
			message: "You can only act as your organisation's agents."
		});
	});

	it('refuses acting as an agent without an active organisation, or signed out', async () => {
		expect(await resolveActor(env, locals('user-1', null), 'agent-1')).toMatchObject({
			ok: false,
			status: 403
		});
		expect(await resolveActor(env, locals(null), 'scout')).toMatchObject({
			ok: false,
			status: 401
		});
	});
});

describe('an agent acting on its own turn', () => {
	it('is the agent, in the organisation its home reports, with no directory read', () => {
		find.mockReset();
		expect(agentActor('org-a', 'agent-1')).toEqual({
			organizationId: 'org-a',
			actor: 'agent:agent-1'
		});
		expect(find).not.toHaveBeenCalled();
	});
});
