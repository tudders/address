// The only server entry point for agents. Routes import this and nothing deeper.

import { createAgentHomes } from './adapters/cloudflare/agent-homes';
import { createAgentDirectory } from './adapters/d1/agent-directory';
import { birthAgent, type BirthAgentInput, type BirthAgentResult } from './application/birth-agent';
import { openHome, type OpenedHome } from './application/open-home';
import type { AgentListing } from './domain/agent';
import type { AgentsDependencies } from './application/dependencies';

export {
	AgentsError,
	HandleTakenError,
	HomeUnavailableError,
	InvalidBirthError
} from './domain/errors';
export type { BirthAgentInput, BirthAgentResult } from './application/birth-agent';
export type { OpenedHome } from './application/open-home';

export function createAgents(env: Env) {
	const deps: AgentsDependencies = {
		directory: createAgentDirectory(env.DB),
		homes: createAgentHomes(env.AGENT_HOME),
		newId: () => crypto.randomUUID(),
		now: () => new Date()
	};

	return {
		birth: (input: BirthAgentInput): Promise<BirthAgentResult> => birthAgent(deps, input),
		list: (organizationId: string): Promise<readonly AgentListing[]> =>
			deps.directory.listForOrganisation(organizationId),
		open: (organizationId: string, handle: string): Promise<OpenedHome | null> =>
			openHome(deps, { organizationId, handle })
	};
}

export type Agents = ReturnType<typeof createAgents>;
