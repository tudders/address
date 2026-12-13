import { describe, expect, it } from 'vitest';

import type { AgentHomes, HomeKey } from '../ports/agent-homes';
import { directoryNotRead, routesNotUsed, testIds } from './not-used.testing';
import { historyLimit, openHome } from './open-home';

// The stage 8 reads of an opened home: each is one call to the home, keyed to the caller's
// organisation, and a history page is 50 messages unless asked, 100 at most.

function world() {
	const calls: unknown[][] = [];
	const record =
		(name: string) =>
		async (key: HomeKey, ...rest: unknown[]) => {
			calls.push([name, key, ...rest]);
			return name as never;
		};
	const homes = {
		latest: record('latest'),
		opening: record('opening'),
		live: record('live')
	} as unknown as AgentHomes;
	const home = openHome(
		{
			homes,
			directory: directoryNotRead,
			routes: routesNotUsed,
			now: () => new Date(),
			...testIds()
		},
		{ organizationId: 'org-a', agentId: 'agent-1' }
	);
	return { home, calls };
}

const key = { agentId: 'agent-1', organizationId: 'org-a' };

describe('historyLimit', () => {
	it('is 50 unless asked, and 100 at most', () => {
		expect(historyLimit(undefined)).toBe(50);
		expect(historyLimit(null)).toBe(50);
		expect(historyLimit(0)).toBe(50);
		expect(historyLimit(-3)).toBe(50);
		expect(historyLimit(2.5)).toBe(50);
		expect(historyLimit(20)).toBe(20);
		expect(historyLimit(100)).toBe(100);
		expect(historyLimit(999_999)).toBe(100);
	});
});

describe('an opened home', () => {
	it('reads the latest page, and the page above it, in one call each', async () => {
		const { home, calls } = world();

		await home.latest();
		await home.latest('older-1', 500);

		expect(calls).toEqual([
			['latest', key, null, 50],
			['latest', key, 'older-1', 100]
		]);
	});

	it('reads the whole first page of the agent page in one call', async () => {
		const { home, calls } = world();

		await home.opening();

		expect(calls).toEqual([['opening', key]]);
	});

	it("hands an upgrade to the home under the caller's organisation", async () => {
		const { home, calls } = world();
		const request = new Request('https://address.example/api/agents/agent-1/live');
		const viewer = { viewer: 'user:sam', until: 1, after: null } as const;

		await home.live(viewer, request);

		expect(calls).toEqual([['live', key, viewer, request]]);
	});
});
