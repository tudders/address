import type { Page } from '$lib/shared/keyset-cursor';
import type { AgentListing, Handle } from '../domain/agent';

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
	 * Claims the listing's handle. The claim is the uniqueness check: 'taken' means the handle
	 * already belongs to an agent anywhere on the platform, and nothing was written.
	 */
	claim(listing: AgentListing): Promise<'claimed' | 'taken'>;
	/** Undoes a claim whose home never opened. Only ever called for an agent that was never born. */
	release(agentId: string): Promise<void>;
	/** Newest first, one page at a time. */
	listForOrganisation(
		organizationId: string,
		cursor: string | null,
		limit: number
	): Promise<Page<AgentListing>>;
	/** Null when the handle does not exist or belongs to another organisation. */
	findInOrganisation(organizationId: string, handle: Handle): Promise<AgentListing | null>;
	/**
	 * Any organisation's agent, by its global handle. Only for deliveries addressed to the agent
	 * itself (its email address, its webhook), never for a reader: what it returns is not the
	 * caller's to see.
	 */
	findByHandle(handle: Handle): Promise<AgentListing | null>;
	/**
	 * Brings the listing's copy of the profile up to `version`. Idempotent and order-proof: a
	 * projection older than the one already applied changes nothing, so redelivery and reordering
	 * are both safe.
	 */
	project(projection: ListingProjection): Promise<void>;
}
