import type { Page } from '$lib/shared/keyset-cursor';
import type { AgentId, AgentListing } from '../domain/agent';

/** The parts of a home's profile the directory keeps a copy of, stamped with the profile version. */
export interface ListingProjection {
	readonly agentId: string;
	readonly name: string;
	readonly purpose: string;
	readonly version: number;
}

/**
 * The directory: which agents exist, where they are, and who owns them. Durable Objects cannot be
 * enumerated, so this index is how anything finds an agent without waking it.
 *
 * Every read is either one keyed lookup or one bounded page. Nothing here returns "all of"
 * anything, because nothing here has an upper bound.
 */
export interface AgentDirectory {
	/**
	 * Lists a newly born agent. The id is unique by construction (ADR 0007), so birth coordinates
	 * with nothing, except a birth key: one member's key names one agent, for ever. `exists` means
	 * the row was not written: this id, or this member's key, is already listed.
	 */
	register(
		listing: AgentListing & { readonly birthKey?: string | null }
	): Promise<'registered' | 'exists'>;
	/** The agent a member's birth with this key made, if any (stage 6). One indexed read. */
	findByBirthKey(userId: string, birthKey: string): Promise<AgentListing | null>;
	/** Undoes a listing whose home never opened. Only ever called for an agent that was never born. */
	release(agentId: string): Promise<void>;
	/** Newest first, one page at a time. */
	listForOrganisation(
		organizationId: string,
		cursor: string | null,
		limit: number
	): Promise<Page<AgentListing>>;
	/**
	 * The ids of the organisation's newest agents, at most `limit` of them: one bounded index range.
	 * Enough to check a cap without counting (`count(*)` is banned).
	 */
	firstInOrganisation(organizationId: string, limit: number): Promise<readonly string[]>;
	/** Null when the agent does not exist or belongs to another organisation. */
	findInOrganisation(organizationId: string, agentId: AgentId): Promise<AgentListing | null>;
	/**
	 * Any organisation's agent, by id. Only for adopting a home born before stage 4, never for a
	 * reader: what it returns is not the caller's to see.
	 */
	findById(agentId: AgentId): Promise<AgentListing | null>;
	/**
	 * Brings the listing's copy of the profile up to `version`. Idempotent and order-proof: a
	 * projection older than the one already applied changes nothing, so redelivery and reordering
	 * are both safe.
	 */
	project(projection: ListingProjection): Promise<void>;
}
