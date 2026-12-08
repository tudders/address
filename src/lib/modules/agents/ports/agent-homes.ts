import type { AgentProfile, Handle } from '../domain/agent';
import type { Receipt } from '../domain/receipt';

export interface HomeBirth {
	readonly agentId: string;
	readonly handle: Handle;
	readonly name: string;
	readonly purpose: string;
	/** Canonical key of who performed the birth, e.g. `user:<id>`. */
	readonly actor: string;
	readonly bornAt: Date;
}

/** Every agent's private home. One per agent, addressed by agent id. */
export interface AgentHomes {
	/**
	 * Opens the home and records the birth receipt. Idempotent: a repeated birth of the same agent
	 * returns the original receipt rather than writing a second one.
	 */
	birth(birth: HomeBirth): Promise<Receipt>;
	profile(agentId: string): Promise<AgentProfile | null>;
	/** Newest first. */
	trail(agentId: string, limit: number): Promise<readonly Receipt[]>;
}
