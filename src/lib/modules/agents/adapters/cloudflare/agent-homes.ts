import { HomeUnavailableError } from '../../domain/errors';
import type { AgentHomes } from '../../ports/agent-homes';

// Every agent's home is the Durable Object named by its agent id. There is no provisioning: the
// first call to a name creates the object.
export function createAgentHomes(namespace: Env['AGENT_HOME']): AgentHomes {
	const home = (agentId: string) => namespace.get(namespace.idFromName(agentId));

	return {
		birth: (birth) => home(birth.agentId).birth(birth),
		profile: (agentId) => home(agentId).profile(),
		async amend(agentId, change) {
			const amended = await home(agentId).amend(change);
			// The directory listed this agent, so its home must have been born. If it hasn't, the two
			// stores disagree. Report that as a home problem, never as "not found".
			if (!amended) throw new HomeUnavailableError('the home has no profile');
			return amended;
		},
		trail: (agentId, cursor, limit) => home(agentId).trail(cursor, limit)
	};
}
