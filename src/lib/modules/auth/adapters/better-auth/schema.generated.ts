import { relations, sql } from 'drizzle-orm';
import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const base_auth_user = sqliteTable('base_auth_user', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	email: text('email').notNull().unique(),
	emailVerified: integer('email_verified', { mode: 'boolean' }).default(false).notNull(),
	image: text('image'),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.$onUpdate(() => /* @__PURE__ */ new Date())
		.notNull()
});

export const base_auth_session = sqliteTable(
	'base_auth_session',
	{
		id: text('id').primaryKey(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		token: text('token').notNull().unique(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
		ipAddress: text('ip_address'),
		userAgent: text('user_agent'),
		userId: text('user_id')
			.notNull()
			.references(() => base_auth_user.id, { onDelete: 'cascade' }),
		activeOrganizationId: text('active_organization_id')
	},
	(table) => [index('base_auth_session_userId_idx').on(table.userId)]
);

export const base_auth_identity = sqliteTable(
	'base_auth_identity',
	{
		id: text('id').primaryKey(),
		accountId: text('account_id').notNull(),
		providerId: text('provider_id').notNull(),
		userId: text('user_id')
			.notNull()
			.references(() => base_auth_user.id, { onDelete: 'cascade' }),
		accessToken: text('access_token'),
		refreshToken: text('refresh_token'),
		idToken: text('id_token'),
		accessTokenExpiresAt: integer('access_token_expires_at', {
			mode: 'timestamp_ms'
		}),
		refreshTokenExpiresAt: integer('refresh_token_expires_at', {
			mode: 'timestamp_ms'
		}),
		scope: text('scope'),
		password: text('password'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull()
	},
	(table) => [index('base_auth_identity_userId_idx').on(table.userId)]
);

export const base_auth_verification_token = sqliteTable(
	'base_auth_verification_token',
	{
		id: text('id').primaryKey(),
		identifier: text('identifier').notNull(),
		value: text('value').notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull()
	},
	(table) => [index('base_auth_verification_token_identifier_idx').on(table.identifier)]
);

export const base_auth_organization = sqliteTable(
	'base_auth_organization',
	{
		id: text('id').primaryKey(),
		name: text('name').notNull(),
		slug: text('slug').notNull().unique(),
		logo: text('logo'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		metadata: text('metadata')
	},
	(table) => [uniqueIndex('base_auth_organization_slug_uidx').on(table.slug)]
);

export const base_auth_member = sqliteTable(
	'base_auth_member',
	{
		id: text('id').primaryKey(),
		organizationId: text('organization_id')
			.notNull()
			.references(() => base_auth_organization.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => base_auth_user.id, { onDelete: 'cascade' }),
		role: text('role').default('member').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [
		index('base_auth_member_organizationId_idx').on(table.organizationId),
		index('base_auth_member_userId_idx').on(table.userId)
	]
);

export const base_auth_invitation = sqliteTable(
	'base_auth_invitation',
	{
		id: text('id').primaryKey(),
		organizationId: text('organization_id')
			.notNull()
			.references(() => base_auth_organization.id, { onDelete: 'cascade' }),
		email: text('email').notNull(),
		role: text('role'),
		status: text('status').default('pending').notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		inviterId: text('inviter_id')
			.notNull()
			.references(() => base_auth_user.id, { onDelete: 'cascade' })
	},
	(table) => [
		index('base_auth_invitation_organizationId_idx').on(table.organizationId),
		index('base_auth_invitation_email_idx').on(table.email)
	]
);

export const base_auth_userRelations = relations(base_auth_user, ({ many }) => ({
	base_auth_sessions: many(base_auth_session),
	base_auth_identitys: many(base_auth_identity),
	base_auth_members: many(base_auth_member),
	base_auth_invitations: many(base_auth_invitation)
}));

export const base_auth_sessionRelations = relations(base_auth_session, ({ one }) => ({
	base_auth_user: one(base_auth_user, {
		fields: [base_auth_session.userId],
		references: [base_auth_user.id]
	})
}));

export const base_auth_identityRelations = relations(base_auth_identity, ({ one }) => ({
	base_auth_user: one(base_auth_user, {
		fields: [base_auth_identity.userId],
		references: [base_auth_user.id]
	})
}));

export const base_auth_organizationRelations = relations(base_auth_organization, ({ many }) => ({
	base_auth_members: many(base_auth_member),
	base_auth_invitations: many(base_auth_invitation)
}));

export const base_auth_memberRelations = relations(base_auth_member, ({ one }) => ({
	base_auth_organization: one(base_auth_organization, {
		fields: [base_auth_member.organizationId],
		references: [base_auth_organization.id]
	}),
	base_auth_user: one(base_auth_user, {
		fields: [base_auth_member.userId],
		references: [base_auth_user.id]
	})
}));

export const base_auth_invitationRelations = relations(base_auth_invitation, ({ one }) => ({
	base_auth_organization: one(base_auth_organization, {
		fields: [base_auth_invitation.organizationId],
		references: [base_auth_organization.id]
	}),
	base_auth_user: one(base_auth_user, {
		fields: [base_auth_invitation.inviterId],
		references: [base_auth_user.id]
	})
}));
