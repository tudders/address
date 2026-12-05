// What the auth module needs in order to deliver an invitation. Mirrors the OTP port: the vendor's
// invitation payload is translated into these product terms by the adapter, so nothing outside
// adapters/ knows the shape Better Auth hands over.

export interface InvitationEmail {
	/** Where the invitation is sent. The recipient may not have an account yet. */
	readonly email: string;
	/** Absolute URL that accepts the invitation. */
	readonly acceptUrl: string;
	readonly organisationName: string;
	/** Display name of whoever sent it, for the body of the message. */
	readonly inviterName: string;
	readonly role: string;
}

export interface InvitationEmailSender {
	send(message: InvitationEmail): Promise<void>;
}
