// Constructs the Better Auth instance. This is the module's Better Auth adapter: every call into the
// vendor's API lives here, so `server.ts` can re-export `createAuth` without any other layer seeing
// the SDK.

import { durableObject } from '$lib/platform/cloudflare/durable-objects';
import { createMembershipReader } from '../d1/membership-reader';
import { createMemberAddresses } from '../kv/member-addresses';
import { getRequestEvent } from '$app/server';
import { product } from '$lib/config/product';
import { createOtpEmailDelivery } from '../otp-email-delivery';
import * as schema from './schema.generated';
import { accessControl, roles } from './access-control';
import { organizationSchemaConfig, runtimeCoreModelConfig } from './model-names';
import { createInvitationEmailDelivery } from '../invitation-email-delivery';
import { creatorRole } from '../../domain/role';
import type { MemberAddresses } from '../../ports/member-addresses';
import type { MembershipEvents } from '../../ports/membership-events';
import { getDb } from '$lib/platform/database/client';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { betterAuth } from 'better-auth';
import { sveltekitCookies } from 'better-auth/svelte-kit';
import { captcha, emailOTP, organization } from 'better-auth/plugins';
import { expo } from '@better-auth/expo';
import { trustedOriginsFor } from './trusted-origins';

function localSecret(env: Env): string {
	if (env.BETTER_AUTH_SECRET) return env.BETTER_AUTH_SECRET;
	if (env.APP_ENV !== 'production') return 'local-development-secret-change-before-deploying';
	throw new Error('BETTER_AUTH_SECRET is required in production.');
}

function kvStorage(kv: KVNamespace) {
	return {
		get: (key: string) => kv.get(key),
		set: (key: string, value: string, ttl?: number) =>
			kv.put(key, value, ttl ? { expirationTtl: Math.max(60, ttl) } : undefined),
		delete: (key: string) => kv.delete(key)
	};
}

function rateLimitStorage(env: Env) {
	const stub = (key: string) => durableObject(env.AUTH_RATE_LIMITER, `rate:${key}`);

	return {
		get: (key: string) => stub(key).get(),
		set: (key: string, value: { key: string; count: number; lastRequest: number }) =>
			stub(key).set(value),
		consume: (key: string, rule: { window: number; max: number }) => stub(key).consume(key, rule)
	};
}

/** Takes an organisation off every session of one person that has it active. */
export interface ActiveOrganisations {
	clear(organizationId: string, userId: string): Promise<void>;
}

/** The two session calls of Better Auth's internal adapter that clearing needs. */
export interface SessionStore {
	listSessions(
		userId: string
	): Promise<readonly { token: string; activeOrganizationId?: string | null }[]>;
	updateSession(token: string, change: { activeOrganizationId: null }): Promise<unknown>;
}

/**
 * Only the sessions that have this organisation active are written; a session on another
 * organisation is left alone, and the person stays signed in. The session is read from the cookie
 * cache for up to a minute (`cookieCache.maxAge`), so the removal binds within about that long: the
 * same delay the cached role already has.
 */
export function activeOrganisations(store: () => Promise<SessionStore>): ActiveOrganisations {
	return {
		clear: async (organizationId, userId) => {
			const sessions = await store();
			for (const session of await sessions.listSessions(userId)) {
				if (session.activeOrganizationId !== organizationId) continue;
				await sessions.updateSession(session.token, { activeOrganizationId: null });
			}
		}
	};
}

/**
 * What follows a membership change, as the organisation plugin's hooks.
 *
 * Who belongs to an organisation decides whose authenticated mail may instruct its agents. That
 * record lives in KV so inbound mail never reads the database: agent mail asks, per address, whether
 * a sender is a member (agents stage 5). A change forgets that person's answer; the next mail reads
 * the truth.
 *
 * Removing a member also tells `events` (agents stage 8: their live sockets close at once). The
 * removal is stored before the plugin calls this, so a listener that fails is logged and never
 * fails the removal: a socket it missed stops at its lease.
 *
 * Removing a member also takes the organisation off that person's sessions (`sessions`). Better
 * Auth 1.6 does that only for someone who removes themselves; a member an admin removed kept it as
 * their active organisation, and every `/api` call and page that trusts the session's organisation
 * kept answering them. It runs before the listeners, and its failure is logged and fails nothing.
 *
 * `/organization/leave` runs no hook in Better Auth 1.6: someone who leaves by themselves keeps
 * their sockets until the lease ends, and their own session's active organisation is cleared.
 */
export function membershipHooks(
	memberAddresses: MemberAddresses,
	events?: MembershipEvents,
	sessions?: ActiveOrganisations
) {
	type Change = { organization: { id: string }; user: { id: string; email: string } };
	const changed = ({ organization, user }: Change) =>
		memberAddresses.changed(organization.id, user.email);
	return {
		afterAddMember: changed,
		afterRemoveMember: async (change: Change) => {
			await changed(change);
			try {
				await sessions?.clear(change.organization.id, change.user.id);
			} catch (cause) {
				console.error("membership: a removed member's sessions could not be cleared", cause);
			}
			try {
				await events?.memberRemoved(change.organization.id, change.user.id);
			} catch (cause) {
				console.error('membership: a listener failed after a member was removed', cause);
			}
		},
		afterAcceptInvitation: changed,
		afterDeleteOrganization: async ({ organization }: Pick<Change, 'organization'>) =>
			memberAddresses.forget(organization.id)
	};
}

/**
 * `events` is how the rest of the product hears of a membership change (`MembershipEvents`). Every
 * caller that builds an instance able to serve `/api/auth` passes it, or a removal goes unheard.
 */
export function createAuth(env: Env, request: Request, events?: MembershipEvents) {
	const origin = new URL(request.url).origin;
	const baseURL = env.BETTER_AUTH_URL || origin;
	const trustedOrigins = trustedOriginsFor(env, origin, baseURL);

	const google =
		env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
			? {
					google: {
						clientId: env.GOOGLE_CLIENT_ID,
						clientSecret: env.GOOGLE_CLIENT_SECRET
					}
				}
			: {};

	const sendVerificationOTP = createOtpEmailDelivery(env);
	const memberAddresses = createMemberAddresses(env.AUTH_KV, createMembershipReader(env.DB));
	// The hooks are options of the instance whose session store they need, so the store is reached
	// through this holder, filled once the instance exists. A hook only runs inside a request the
	// instance is serving.
	const late: { sessions?: () => Promise<SessionStore> } = {};
	const sessions = activeOrganisations(async () => {
		if (!late.sessions) throw new Error('The auth instance is not built yet.');
		return late.sessions();
	});

	const plugins = [
		// Tenancy and access. `creatorRole` matters: it defaults to `owner`, a role this product does
		// not define, so leaving it out would make every organisation creator a member of a role with
		// no permissions at all.
		organization({
			ac: accessControl,
			roles,
			creatorRole,
			schema: organizationSchemaConfig,
			// Without this the plugin writes the invitation row and sends nothing, producing
			// invitations no one ever receives.
			sendInvitationEmail: createInvitationEmailDelivery(env, baseURL),
			organizationHooks: membershipHooks(memberAddresses, events, sessions)
		}),
		emailOTP({
			expiresIn: 300,
			allowedAttempts: 3,
			storeOTP: 'hashed',
			// The plugin rate-limits its own endpoints at 3 per minute, keyed by IP address. That is
			// right for real traffic and impossible for an end-to-end run, where every browser shares
			// 127.0.0.1 and a single invitation journey signs in two people. Raised only under the test
			// environment, and only for these endpoints — the limiter stays on the request path, so the
			// Durable Object storage behind it is still exercised rather than switched off.
			...(env.APP_ENV === 'test' ? { rateLimit: { window: 60, max: 1000 } } : {}),
			...(env.DEV_OTP && env.APP_ENV !== 'production'
				? { generateOTP: () => env.DEV_OTP as string }
				: {}),
			sendVerificationOTP
		}),
		...(env.TURNSTILE_SECRET_KEY
			? [
					captcha({
						provider: 'cloudflare-turnstile' as const,
						secretKey: env.TURNSTILE_SECRET_KEY,
						endpoints: ['/email-otp/send-verification-otp']
					})
				]
			: []),
		// The native Expo app keeps its session in secure storage and sends it as a cookie header, with
		// its URL scheme in `expo-origin`. This plugin maps that header to the request origin (checked
		// against `trustedOrigins`) and enables OAuth redirects back into the app.
		expo(),
		sveltekitCookies(getRequestEvent)
	];

	const auth = betterAuth({
		appName: product.name,
		baseURL,
		secret: localSecret(env),
		trustedOrigins,
		// Runtime behavior is already merged with every `modelName`; do not override `session` or
		// `verification` below this spread or Better Auth will fall back to its legacy table names.
		...runtimeCoreModelConfig,
		database: drizzleAdapter(getDb(env.DB, schema), { provider: 'sqlite', schema }),
		secondaryStorage: kvStorage(env.AUTH_KV),
		rateLimit: { enabled: true, customStorage: rateLimitStorage(env) },
		advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip', 'x-forwarded-for'] } },
		socialProviders: google,
		plugins
	});
	late.sessions = async () => (await auth.$context).internalAdapter;
	return auth;
}

export type Auth = ReturnType<typeof createAuth>;
