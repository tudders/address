import type { Page } from '$lib/shared/keyset-cursor';
import type { AgentAmendment, AgentProfile, Handle } from '../domain/agent';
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

export interface HomeAmendment {
	readonly amendment: AgentAmendment;
	/** Canonical key of who made the change, e.g. `user:<id>`. */
	readonly actor: string;
	readonly at: Date;
}

/** Every agent's private home. One per agent, addressed by agent id. */
export interface AgentHomes {
	/**
	 * Opens the home and records the birth receipt. Idempotent: a repeated birth of the same agent
	 * returns the original receipt rather than writing a second one.
	 */
	birth(birth: HomeBirth): Promise<Receipt>;
	profile(agentId: string): Promise<AgentProfile | null>;
	/**
	 * Changes the profile, bumps its version, and writes an `update` receipt, all in one transaction.
	 * The home owns getting the change into the directory. The caller doesn't, so a crash between
	 * the two stores can't leave the directory stale for ever.
	 */
	amend(
		agentId: string,
		amendment: HomeAmendment
	): Promise<{ profile: AgentProfile; receipt: Receipt }>;
	/** Newest first, one page at a time. */
	trail(agentId: string, cursor: string | null, limit: number): Promise<Page<Receipt>>;
}
