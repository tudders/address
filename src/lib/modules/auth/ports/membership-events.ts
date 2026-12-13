/**
 * What the rest of the product is told when an organisation's membership changes. `auth` knows who
 * left; what must follow belongs to whoever listens (composition wires it), so this module never
 * learns what an agent or a socket is.
 *
 * A listener's failure never undoes the change it was told about: the adapter logs it and carries on.
 */
export interface MembershipEvents {
	/**
	 * A member was removed from an organisation, and the removal is already stored. Agents stage 8
	 * closes that person's live sockets on the organisation's agents here.
	 */
	memberRemoved(organizationId: string, userId: string): Promise<void>;
}
