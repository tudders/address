import type { InvitationEmail, InvitationEmailSender } from '../../ports/invitation-email-sender';

export interface CloudflareInvitationEmailConfig {
	readonly binding: SendEmail;
	readonly from: string;
	readonly fromName: string;
}

interface CloudflareEmailError extends Error {
	readonly code?: string;
}

export function createCloudflareInvitationEmailSender(
	config: CloudflareInvitationEmailConfig
): InvitationEmailSender {
	return {
		async send(message: InvitationEmail): Promise<void> {
			try {
				await config.binding.send({
					from: `${config.fromName} <${config.from}>`,
					to: message.email,
					subject: `${message.inviterName} invited you to ${message.organisationName}`,
					text: [
						`${message.inviterName} has invited you to join ${message.organisationName} as ${message.role}.`,
						'',
						`Accept the invitation: ${message.acceptUrl}`
					].join('\n')
				});
			} catch (cause) {
				const error = cause as CloudflareEmailError;
				const code = error.code ?? 'UNKNOWN';
				const detail = error.message ? `: ${error.message}` : '';
				throw new Error(
					`Cloudflare Email Service rejected the invitation email (${code})${detail}`,
					{ cause }
				);
			}
		}
	};
}
