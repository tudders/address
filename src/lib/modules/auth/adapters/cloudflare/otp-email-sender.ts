import type { OtpEmail, OtpEmailSender } from '../../ports/otp-email-sender';

export interface CloudflareEmailConfig {
	readonly binding: SendEmail;
	readonly from: string;
	readonly fromName: string;
}

interface CloudflareEmailError extends Error {
	readonly code?: string;
}

export function createCloudflareOtpEmailSender(config: CloudflareEmailConfig): OtpEmailSender {
	return {
		async send(message: OtpEmail): Promise<void> {
			try {
				await config.binding.send({
					from: `${config.fromName} <${config.from}>`,
					to: message.email,
					subject: 'Your sign-in code',
					text: `Your one-time sign-in code is ${message.otp}. It expires in five minutes.`
				});
			} catch (cause) {
				const error = cause as CloudflareEmailError;
				const code = error.code ?? 'UNKNOWN';
				const detail = error.message ? `: ${error.message}` : '';
				throw new Error(`Cloudflare Email Service rejected the OTP email (${code})${detail}`, {
					cause
				});
			}
		}
	};
}
