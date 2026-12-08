import type { AgentListing, Handle } from '../domain/agent';

/**
 * The directory: which agents exist, where they are, and who owns them. Durable Objects cannot be
 * enumerated, so this index is how anything finds an agent without waking it.
 */
export interface AgentDirectory {
	/**
	 * Claims the listing's handle. The claim is the uniqueness check: 'taken' means the handle
	 * already belongs to an agent anywhere on the platform, and nothing was written.
	 */
	claim(listing: AgentListing): Promise<'claimed' | 'taken'>;
	/** Undoes a claim whose home never opened. Only ever called for an agent that was never born. */
	release(agentId: string): Promise<void>;
	/** Newest first. */
	listForOrganisation(organizationId: string): Promise<readonly AgentListing[]>;
	/** Null when the handle does not exist or belongs to another organisation. */
	findInOrganisation(organizationId: string, handle: Handle): Promise<AgentListing | null>;
}
