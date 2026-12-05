// Table naming for every Better Auth model, in one place.
//
// Better Auth names its tables `user`, `session`, `account`, `verification`, `organization`,
// `member`, `invitation`. This repository names tables `base_<context>_<entity>`
// (docs/architecture/database.md#naming), and `account` in particular is a store of OAuth identity
// links and credential material rather than anything a product would call an account.
//
// Renames go through the vendor's `modelName` option, never through an edit to schema.generated.ts,
// which is regenerated from this configuration.
//
// This file is imported by BOTH the runtime config (create-auth.ts) and the schema generator config
// (tooling/better-auth/schema-config.ts). The two must agree or the generated schema will not match
// the tables the app reads at runtime, so it deliberately has no imports of its own -- the tooling
// config loads it outside Vite, where `$lib` does not resolve.

export const authModelNames = {
	user: 'base_auth_user',
	session: 'base_auth_session',
	account: 'base_auth_identity',
	verification: 'base_auth_verification_token',
	organization: 'base_auth_organization',
	member: 'base_auth_member',
	invitation: 'base_auth_invitation'
} as const;

/** Core-model naming, spread into `betterAuth({...})`. */
export const coreModelConfig = {
	user: { modelName: authModelNames.user },
	session: { modelName: authModelNames.session },
	account: { modelName: authModelNames.account },
	verification: { modelName: authModelNames.verification }
} as const;

/**
 * Runtime-only behavior merged with the core model names. Keeping each model's options together
 * prevents a later Better Auth option from replacing `modelName` and falling back to the vendor's
 * old `session` or `verification` table name.
 */
export const runtimeCoreModelConfig = {
	...coreModelConfig,
	session: {
		...coreModelConfig.session,
		cookieCache: { enabled: true, maxAge: 60 }
	},
	verification: {
		...coreModelConfig.verification,
		storeInDatabase: true
	}
} as const;

/** Organisation-plugin naming, passed as the plugin's `schema` option. */
export const organizationSchemaConfig = {
	organization: { modelName: authModelNames.organization },
	member: { modelName: authModelNames.member },
	invitation: { modelName: authModelNames.invitation }
} as const;
