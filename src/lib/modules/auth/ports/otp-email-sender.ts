// What the auth module needs from *an* email delivery provider. Implemented by adapters/cloudflare
// today; swapping provider means writing a second adapter and changing the selection in
// server/otp-email.ts, not touching Better Auth configuration.

export type OtpEmailType = 'sign-in' | 'email-verification' | 'forget-password' | 'change-email';

export interface OtpEmail {
	readonly email: string;
	readonly otp: string;
	readonly type: OtpEmailType;
}

export interface OtpEmailSender {
	send(message: OtpEmail): Promise<void>;
}
