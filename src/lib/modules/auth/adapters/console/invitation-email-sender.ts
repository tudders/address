import type { InvitationEmailSender } from '../../ports/invitation-email-sender';

/** Local development delivery: prints the accept link to the Worker log instead of sending mail. */
export const consoleInvitationEmailSender: InvitationEmailSender = {
	async send(message) {
		console.info(
			`[auth:local] invitation to ${message.email} for ${message.organisationName} (${message.role}): ${message.acceptUrl}`
		);
	}
};
