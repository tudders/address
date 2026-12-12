/**
 * Whether an address belongs to a member of an organisation, kept where a hot path can ask without
 * the database: inbound agent mail asks it whether a sender the receiving server vouched for is one
 * of the agent's owners. One key per address, so the question never moves a roster (agents stage 5).
 */
export interface MemberAddresses {
	/** Whether `email` is a verified member's address. Filled from the database on a miss. */
	isMember(organisationId: string, email: string): Promise<boolean>;
	/** Someone joined or left with this address: forget what was kept, so the next ask reads afresh. */
	changed(organisationId: string, email: string): Promise<void>;
	/** Drops every address kept for an organisation that no longer exists. */
	forget(organisationId: string): Promise<void>;
}
