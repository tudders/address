import { beforeEach, describe, expect, it, vi } from 'vitest';

// Route-level checks for the agents approvals API (stage 6). They live here, not beside the routes,
// because `architecture:check` forbids anything under src/routes from importing a `+server.ts`.

const decideApproval = vi.fn();
const approvals = vi.fn();

vi.mock('$lib/modules/agents/server', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/modules/agents/server')>();
	return {
		...actual,
		createAgents: () => ({
			decideApproval,
			open: (_organizationId: string, agentId: string) =>
				actual.isAgentId(agentId) ? { agentId, approvals } : null
		})
	};
});

const { ApprovalConflictError, ApprovalNotFoundError } = await import('$lib/modules/agents/server');
const approvalsRoute = await import('../../routes/api/agents/[agent]/approvals/+server');
const decideRoute = await import('../../routes/api/agents/[agent]/approvals/[approvalId]/+server');

const agentId = '01m9dg51rbfpnpkgmptc3wxkxv';
const points: unknown[] = [];
const platform = {
	env: {
		APP_ENV: 'production',
		METRICS: { writeDataPoint: (point: unknown) => points.push(point) }
	}
} as unknown as App.Platform;

function localsAs(role: 'admin' | 'user') {
	return {
		user: { id: 'user-1' },
		session: { activeOrganizationId: 'org-a' },
		organisationRole: async () => role
	} as unknown as App.Locals;
}

function decide(body: unknown, locals: App.Locals) {
	const request = new Request(`https://address.example/api/agents/${agentId}/approvals/appr-1`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
	type Handler = (event: never) => Promise<Response>;
	return (decideRoute.POST as unknown as Handler)({
		request,
		locals,
		platform,
		params: { agent: agentId, approvalId: 'appr-1' }
	} as never);
}

async function errorOf(response: Response) {
	return ((await response.json()) as { error: { code: string } }).error.code;
}

const at = new Date('2026-12-12T10:00:00Z');
function resolved(status: 'granted' | 'revoked', fresh = true) {
	return {
		fresh,
		approval: {
			id: 'appr-1',
			actionId: 'act-1',
			reason: 'public',
			status,
			requestedAt: at,
			resolvedBy: 'user:user-1',
			resolvedAt: at,
			receiptId: 'r-1'
		},
		action: {
			id: 'act-1',
			messageId: 'm-1',
			initiator: 'user:ana',
			tool: 'create_forum',
			destination: 'place:3f2a8c4e-1b2d-4e5f-8a9b-0c1d2e3f4a5b',
			visibility: 'public',
			input: { tool: 'create_forum', title: 'Seed Library', visibility: 'public' },
			inputHash: 'sha256:h',
			tainted: false,
			status: status === 'granted' ? 'ready' : 'refused',
			reason: status === 'granted' ? null : 'approval_revoked',
			result: null,
			receiptId: null,
			createdAt: at,
			updatedAt: at
		}
	};
}

beforeEach(() => {
	decideApproval.mockReset();
	approvals.mockReset();
	points.length = 0;
});

describe('POST /api/agents/<id>/approvals/<approvalId>', () => {
	it('refuses a member who is not an admin with 403 forbidden, and decides nothing', async () => {
		const response = await decide({ decision: 'grant' }, localsAs('user'));

		expect(response.status).toBe(403);
		expect(await errorOf(response)).toBe('forbidden');
		expect(decideApproval).not.toHaveBeenCalled();
		expect(points).toEqual([]);
	});

	it('lets an admin grant, as themselves, and writes one security point', async () => {
		decideApproval.mockResolvedValue({ ok: true, value: resolved('granted') });

		const response = await decide({ decision: 'grant' }, localsAs('admin'));

		expect(response.status).toBe(200);
		expect(decideApproval).toHaveBeenCalledWith({
			organizationId: 'org-a',
			userId: 'user-1',
			agentId,
			approvalId: 'appr-1',
			decision: 'grant'
		});
		const body = (await response.json()) as { approval: { status: string }; action: object };
		expect(body.approval.status).toBe('granted');
		expect(body.action).toMatchObject({
			id: 'act-1',
			summary: 'Create the public forum Seed Library',
			status: 'ready'
		});
		expect(points).toEqual([
			{
				indexes: [agentId],
				blobs: ['security', 'chat', 'approval_granted', 'create_forum', '0', 'public', 'act-1'],
				doubles: [1, 0]
			}
		]);
	});

	it('answers the same decision again without a second point', async () => {
		decideApproval.mockResolvedValue({ ok: true, value: resolved('granted', false) });

		const response = await decide({ decision: 'grant' }, localsAs('admin'));

		expect(response.status).toBe(200);
		expect(points).toEqual([]);
	});

	it('answers the other decision with 409 conflict, and an unknown approval with 404', async () => {
		decideApproval.mockResolvedValueOnce({ ok: false, error: new ApprovalConflictError() });
		decideApproval.mockResolvedValueOnce({ ok: false, error: new ApprovalNotFoundError() });

		const conflict = await decide({ decision: 'revoke' }, localsAs('admin'));
		const missing = await decide({ decision: 'grant' }, localsAs('admin'));

		expect([conflict.status, await errorOf(conflict)]).toEqual([409, 'conflict']);
		expect([missing.status, await errorOf(missing)]).toEqual([404, 'not_found']);
	});

	it('refuses anything but a decision', async () => {
		const response = await decide({ decision: 'grant', actor: 'user:someone' }, localsAs('admin'));
		expect(response.status).toBe(400);
		expect(decideApproval).not.toHaveBeenCalled();
	});
});

describe('GET /api/agents/<id>/approvals', () => {
	it('lists pending approvals to any member', async () => {
		approvals.mockResolvedValue({ items: [], next: null });
		type Handler = (event: never) => Promise<Response>;

		const response = await (approvalsRoute.GET as unknown as Handler)({
			url: new URL(`https://address.example/api/agents/${agentId}/approvals?status=pending`),
			locals: localsAs('user'),
			platform,
			params: { agent: agentId }
		} as never);

		expect(response.status).toBe(200);
		expect(approvals).toHaveBeenCalledWith('pending', null, undefined);
	});
});
