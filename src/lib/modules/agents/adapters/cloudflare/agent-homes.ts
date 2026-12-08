import type { AgentHomes } from '../../ports/agent-homes';

// Every agent's home is the Durable Object named by its agent id. There is no provisioning: the
// first call to a name creates the object.
export function createAgentHomes(namespace: Env['AGENT_HOME']): AgentHomes {
	const home = (agentId: string) => namespace.get(namespace.idFromName(agentId));

	return {
		birth: (birth) => home(birth.agentId).birth(birth),
		profile: (agentId) => home(agentId).profile(),
		trail: (agentId, limit) => home(agentId).trail(limit)
	};
}
