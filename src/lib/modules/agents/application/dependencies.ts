import type { AgentDirectory } from '../ports/agent-directory';
import type { AgentHomes } from '../ports/agent-homes';

export interface AgentsDependencies {
	readonly directory: AgentDirectory;
	readonly homes: AgentHomes;
	readonly newId: () => string;
	readonly now: () => Date;
}
