// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		interface Platform {
			env: Env;
			ctx: ExecutionContext;
			caches: CacheStorage;
			cf?: IncomingRequestCfProperties;
		}

		// interface Error {}
		interface Locals {
			auth: import('$lib/modules/auth/server').Auth;
			// The organisation plugin adds `activeOrganizationId` to the session at runtime, but the
			// plugin list is assembled conditionally (captcha and the dev OTP override depend on env),
			// which widens the array type and loses per-plugin inference. Declaring the field here keeps
			// the session type honest about what the app actually reads.
			session:
				| (import('$lib/modules/auth/server').Auth['$Infer']['Session']['session'] & {
						activeOrganizationId?: string | null;
						activeOrganizationRole?: string | null;
				  })
				| null;
			user: import('$lib/modules/auth/server').Auth['$Infer']['Session']['user'] | null;
			// The caller's role in the active organisation, resolved at most once per request
			// (ADR 0003). Every load, section, and action asks this rather than establishing
			// identity for itself — a per-section lookup multiplies by section count.
			organisationRole: import('$lib/modules/auth/server').CallerRoleResolver;
		}
		// interface PageData {}
		// interface PageState {}
	}
}

export {};
