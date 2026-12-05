// Whether someone was invited before deciding they need an organisation of their own.
//
// Narrow on purpose. The bootstrap does not need the invitation, its role, or who sent it — only
// whether one is waiting, and which one to send them to.

export interface PendingInvitationLookup {
	/** The id of a pending, unexpired invitation for this address, or null if there is none. */
	firstFor(email: string): Promise<string | null>;
}
