// The only server entry point for agents. Routes import this and nothing deeper.

import type { Page } from '$lib/shared/keyset-cursor';
import { createAgentHomes } from './adapters/cloudflare/agent-homes';
import { createAgentDirectory } from './adapters/d1/agent-directory';
import { amendAgent, type AmendAgentInput, type AmendAgentResult } from './application/amend-agent';
import { birthAgent, type BirthAgentInput, type BirthAgentResult } from './application/birth-agent';
import { openHome, type OpenedHome } from './application/open-home';
import { pageLimit, type AgentListing } from './domain/agent';
import type { AgentsDependencies } from './application/dependencies';

export {
	AgentNotFoundError,
	AgentsError,
	HandleTakenError,
	HomeUnavailableError,
	InvalidAmendmentError,
	InvalidBirthError,
	statusOf
} from './domain/errors';
export type { AmendAgentInput, AmendAgentResult } from './application/amend-agent';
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
		amend: (input: AmendAgentInput): Promise<AmendAgentResult> => amendAgent(deps, input),
		/** One page of the organisation's agents, newest first. */
		list: (
			organizationId: string,
			cursor: string | null = null,
			limit?: number
		): Promise<Page<AgentListing>> =>
			deps.directory.listForOrganisation(organizationId, cursor, pageLimit(limit)),
		/** One indexed read. Use it to check ownership without waking the agent's home. */
		find: (organizationId: string, handle: string): Promise<AgentListing | null> =>
			deps.directory.findInOrganisation(organizationId, handle),
		open: (organizationId: string, handle: string): Promise<OpenedHome | null> =>
			openHome(deps, { organizationId, handle })
	};
}

export type Agents = ReturnType<typeof createAgents>;
