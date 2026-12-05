import type { OtpEmailSender } from '../../ports/otp-email-sender';

/** Local development delivery: prints the code to the Worker log instead of sending mail. */
export const consoleOtpEmailSender: OtpEmailSender = {
	async send(message) {
		console.info(`[auth:local] ${message.type} OTP for ${message.email}: ${message.otp}`);
	}
};
