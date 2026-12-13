import { describe, expect, it } from 'vitest';

import type { AgentDirectory } from '../ports/agent-directory';
import type { AgentHomes } from '../ports/agent-homes';
import { closeViewer } from './close-viewer';
import { directoryNotRead } from './not-used.testing';

// Closing a removed member's live sockets (stage 8): one directory read, then one call to each of
// the organisation's homes. Which sockets a home closes is proved with the home.

function world(agentIds: readonly string[], unreachable: readonly string[] = []) {
	const reads: { organizationId: string; limit: number }[] = [];
	const drops: { agentId: string; viewer: string }[] = [];
	const directory: AgentDirectory = {
		...directoryNotRead,
		async firstInOrganisation(organizationId, limit) {
			reads.push({ organizationId, limit });
			return agentIds.slice(0, limit);
		}
	};
	const homes = {
		async dropViewer(agentId: string, viewer: `user:${string}`) {
			drops.push({ agentId, viewer });
			if (unreachable.includes(agentId)) throw new Error('home unreachable');
			return { closed: agentId === 'agent-1' ? 2 : 0 };
		}
	} as unknown as AgentHomes;
	return { deps: { directory, homes }, reads, drops };
}

describe('closeViewer', () => {
	it("reads the organisation's agents once and asks each home to drop the viewer", async () => {
		const { deps, reads, drops } = world(['agent-1', 'agent-2', 'agent-3']);

		const result = await closeViewer(deps, { organizationId: 'org-a', viewer: 'user:ana' });

		expect(reads).toEqual([{ organizationId: 'org-a', limit: 5 }]);
		expect(drops).toEqual([
			{ agentId: 'agent-1', viewer: 'user:ana' },
			{ agentId: 'agent-2', viewer: 'user:ana' },
			{ agentId: 'agent-3', viewer: 'user:ana' }
		]);
		expect(result).toEqual({ agents: 3, closed: 2, failed: 0 });
	});

	it('never asks more than five homes', async () => {
		const { deps, drops } = world(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']);

		await closeViewer(deps, { organizationId: 'org-a', viewer: 'user:ana' });

		expect(drops).toHaveLength(5);
	});

	it('asks no home when the organisation has no agent', async () => {
		const { deps, drops } = world([]);

		const result = await closeViewer(deps, { organizationId: 'org-a', viewer: 'user:ana' });

		expect(drops).toEqual([]);
		expect(result).toEqual({ agents: 0, closed: 0, failed: 0 });
	});

	it('still asks the other homes when one cannot be reached', async () => {
		const { deps, drops } = world(['agent-1', 'agent-2', 'agent-3'], ['agent-2']);

		const result = await closeViewer(deps, { organizationId: 'org-a', viewer: 'user:ana' });

		expect(drops.map((drop) => drop.agentId)).toEqual(['agent-1', 'agent-2', 'agent-3']);
		expect(result).toEqual({ agents: 3, closed: 2, failed: 1 });
	});
});
