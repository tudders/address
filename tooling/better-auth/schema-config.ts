import { createClient } from '@libsql/client';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { betterAuth } from 'better-auth';
import { emailOTP, organization } from 'better-auth/plugins';
import { drizzle } from 'drizzle-orm/libsql';
import {
	coreModelConfig,
	organizationSchemaConfig
} from '../../src/lib/modules/auth/adapters/better-auth/model-names';

// Build-time configuration for Better Auth's schema generator. Runtime auth uses D1.
//
// Anything here that changes the shape of a table must match create-auth.ts exactly -- the table
// names come from the shared model-names module for that reason. Options that only affect behaviour
// (roles, invitation email, captcha) are left out: they do not touch the schema.
const client = createClient({ url: 'file:auth-schema.db' });

export const auth = betterAuth({
	appName: 'Starter Culture',
	secret: 'schema-generation-only-secret-change-me',
	baseURL: 'http://localhost:5173',
	...coreModelConfig,
	database: drizzleAdapter(drizzle(client), { provider: 'sqlite' }),
	plugins: [
		emailOTP({ async sendVerificationOTP() {} }),
		organization({ schema: organizationSchemaConfig })
	]
});
