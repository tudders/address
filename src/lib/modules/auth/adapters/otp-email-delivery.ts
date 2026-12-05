// The only place that knows which provider delivers auth email. Swapping Cloudflare for another
// provider means writing a new adapter beside this file and changing this selection; create-auth.ts
// and the port stay untouched.

import { consoleOtpEmailSender } from './console/otp-email-sender';
import { createCloudflareOtpEmailSender } from './cloudflare/otp-email-sender';
import { product } from '$lib/config/product';
import type { OtpEmail, OtpEmailSender } from '../ports/otp-email-sender';

export function createOtpEmailSender(env: Env): OtpEmailSender {
	if (env.EMAIL && env.MAIL_FROM) {
		return createCloudflareOtpEmailSender({
			binding: env.EMAIL,
			from: env.MAIL_FROM,
			fromName: product.name
		});
	}

	if (env.APP_ENV === 'production') {
		// Fail at send time, not at construction: a missing mail provider must break OTP delivery,
		// not every request that touches the session.
		return {
			async send() {
				throw new Error('The EMAIL binding and MAIL_FROM are required in production.');
			}
		};
	}

	return consoleOtpEmailSender;
}

export function createOtpEmailDelivery(env: Env): (message: OtpEmail) => Promise<void> {
	const sender = createOtpEmailSender(env);
	return (message) => sender.send(message);
}
