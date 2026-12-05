import { eq, lt } from 'drizzle-orm';

import { getDb } from '$lib/platform/database/client';
import * as schema from './schema';
import type { OAuthAuthorizationState, OAuthStateStore } from '../../ports/oauth-state-store';

export function createOAuthStateStore(d1: D1Database): OAuthStateStore {
	const db = getDb(d1, schema);

	return {
		async create(state) {
			await db.insert(schema.integrationOauthState).values({
				state: state.state,
				organizationId: state.organizationId,
				userId: state.userId,
				providerId: state.providerId,
				codeVerifier: state.codeVerifier,
				redirectPath: state.redirectPath,
				connectionId: state.connectionId,
				createdAt: state.createdAt,
				expiresAt: state.expiresAt
			});

			// Opportunistic sweep of abandoned authorizations: a tenant who starts a connect and closes
			// the tab leaves a row behind, and nothing else would ever remove it.
			await db
				.delete(schema.integrationOauthState)
				.where(lt(schema.integrationOauthState.expiresAt, new Date().toISOString()));
		},

		async consume(state) {
			// The DELETE ... RETURNING *is* the single-use lock: two concurrent callbacks with the same
			// state produce one row and one empty result, with no read-then-write race between them.
			const rows = await db
				.delete(schema.integrationOauthState)
				.where(eq(schema.integrationOauthState.state, state))
				.returning();

			const row = rows[0];
			if (!row) return null;
			// Expiry is checked after deletion: an expired state is consumed and discarded either way.
			if (row.expiresAt <= new Date().toISOString()) return null;

			return {
				state: row.state,
				organizationId: row.organizationId,
				userId: row.userId,
				providerId: row.providerId,
				codeVerifier: row.codeVerifier,
				redirectPath: row.redirectPath,
				connectionId: row.connectionId,
				createdAt: row.createdAt,
				expiresAt: row.expiresAt
			} satisfies OAuthAuthorizationState;
		}
	};
}
