// The only place that knows which provider delivers invitation email, and the only place that
// translates Better Auth's invitation payload into the product's own terms.

import { consoleInvitationEmailSender } from './console/invitation-email-sender';
import { createCloudflareInvitationEmailSender } from './cloudflare/invitation-email-sender';
import { product } from '$lib/config/product';
import type { InvitationEmailSender } from '../ports/invitation-email-sender';

export function createInvitationEmailSender(env: Env): InvitationEmailSender {
	if (env.EMAIL && env.MAIL_FROM) {
		return createCloudflareInvitationEmailSender({
			binding: env.EMAIL,
			from: env.MAIL_FROM,
			fromName: product.name
		});
	}

	if (env.APP_ENV === 'production') {
		// Fail at send time rather than at construction, matching OTP delivery: a missing mail
		// provider must break invitations, not every request that touches the session.
		return {
			async send() {
				throw new Error('The EMAIL binding and MAIL_FROM are required in production.');
			}
		};
	}

	return consoleInvitationEmailSender;
}

/** What Better Auth hands to `sendInvitationEmail`, narrowed to the fields this adapter reads. */
interface VendorInvitation {
	readonly id: string;
	readonly email: string;
	readonly role: string;
	readonly organization: { readonly name: string };
	readonly inviter: { readonly user: { readonly name?: string | null; readonly email: string } };
}

export function createInvitationEmailDelivery(
	env: Env,
	baseUrl: string
): (data: VendorInvitation) => Promise<void> {
	const sender = createInvitationEmailSender(env);

	return async (data) => {
		// The accept link has to be absolute and has to point at this deployment. The vendor passes a
		// request as a second argument, but only when the invitation came in over HTTP -- a server
		// action calling the API directly gets `undefined` -- so the origin comes from the same
		// resolved base URL the auth instance itself was built with.
		const acceptUrl = `${baseUrl.replace(/\/$/, '')}/invitations/${data.id}`;

		await sender.send({
			email: data.email,
			acceptUrl,
			organisationName: data.organization.name,
			inviterName: data.inviter.user.name || data.inviter.user.email,
			role: data.role
		});
	};
}
