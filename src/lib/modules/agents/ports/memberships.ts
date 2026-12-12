/**
 * Who is a member of an organisation now, for the authority re-check before an action runs (agents
 * stage 6, plan decision 13). Read from the database's primary, never a cache or a replica, so a
 * removal committed before execution always counts. Implemented in composition, where auth is.
 */
export interface Memberships {
	/** The member's role in the organisation, or null when they are not a member. */
	roleOf(organizationId: string, userId: string): Promise<string | null>;
	/**
	 * Whether this address is a member's verified email now (agents stage 7), for an action owner
	 * mail asked for. From the database's primary.
	 */
	isMemberAddress(organizationId: string, email: string): Promise<boolean>;
}
