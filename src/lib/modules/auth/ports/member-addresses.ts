/**
 * The email addresses of an organisation's members, kept where a hot path can read them without the
 * database: inbound agent mail asks it whether an authenticated sender is one of the agent's owners
 * (agents stage 4). Rewritten whenever membership changes, and filled from the members on a miss.
 */
export interface MemberAddresses {
	/** Lower-cased. Every sign-in proves its address, so each one is verified. */
	addressesOf(organisationId: string): Promise<readonly string[]>;
	/** Re-reads the organisation's members and rewrites the record. Called on every membership change. */
	refresh(organisationId: string): Promise<void>;
	/** Drops the record of an organisation that no longer exists. */
	forget(organisationId: string): Promise<void>;
}
