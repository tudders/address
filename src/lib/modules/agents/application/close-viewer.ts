import { agentRules } from '../domain/agent';
import type { AgentsDependencies } from './dependencies';

/** What closing a viewer's sockets did: how many homes were asked, and how many sockets closed. */
export interface ViewerClosed {
	readonly agents: number;
	readonly closed: number;
	/** Homes that could not be reached. Their sockets stop at their lease instead. */
	readonly failed: number;
}

/**
 * Closes a viewer's live sockets on every agent of an organisation they no longer belong to (agents
 * stage 8). One directory read (the organisation's agents, five at most) and one call to each home,
 * which closes that viewer's sockets `4403` from memory and writes nothing.
 *
 * Never throws for one home: a home that cannot be reached is counted and the others are still
 * asked. A socket it missed is sent nothing after its lease ends, and its reconnect is refused by the
 * member read at the upgrade.
 */
export async function closeViewer(
	deps: Pick<AgentsDependencies, 'directory' | 'homes'>,
	input: { organizationId: string; viewer: `user:${string}` }
): Promise<ViewerClosed> {
	const agentIds = await deps.directory.firstInOrganisation(
		input.organizationId,
		agentRules.perOrganisation
	);
	const answers = await Promise.allSettled(
		agentIds.map((agentId) => deps.homes.dropViewer(agentId, input.viewer))
	);
	let closed = 0;
	let failed = 0;
	for (const answer of answers) {
		if (answer.status === 'fulfilled') closed += answer.value.closed;
		else failed += 1;
	}
	return { agents: agentIds.length, closed, failed };
}
