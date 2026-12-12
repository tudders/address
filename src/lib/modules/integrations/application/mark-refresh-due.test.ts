import { describe, expect, it, vi } from 'vitest';

import { markRefreshDue } from './mark-refresh-due';
import { needsRefresh } from './refresh-credentials';
import type { ConnectionRepository, IntegrationConnection } from '../ports/connection-repository';
import type { IntegrationDependencies } from './dependencies';

const anHourFromNow = () => new Date(Date.now() + 3_600_000).toISOString();

function connection(overrides: Partial<IntegrationConnection> = {}): IntegrationConnection {
	return {
		id: 'connection-1',
		organizationId: 'tenant-1',
		providerId: 'oauthy',
		externalAccountId: null,
		displayName: 'OAuthy',
		authMode: 'oauth2',
		credentialRef: 'cred_1',
		grantedScopes: ['data.read'],
		status: 'active',
		expiresAt: anHourFromNow(),
		refreshAfter: anHourFromNow(),
		createdBy: 'user-1',
		createdAt: new Date(0).toISOString(),
		updatedAt: new Date(0).toISOString(),
		...overrides
	};
}

function createDeps(...rows: readonly IntegrationConnection[]) {
	const store = new Map(rows.map((row) => [row.id, row]));
	const connections: ConnectionRepository = {
		async findById(organizationId, connectionId) {
			const row = store.get(connectionId);
			return row && row.organizationId === organizationId ? row : null;
		},
		async listByOrganisation(organizationId) {
			return [...store.values()].filter((row) => row.organizationId === organizationId);
		},
		async save(row) {
			store.set(row.id, row);
		},
		async updateStatus(organizationId, connectionId, patch) {
			const row = store.get(connectionId);
			if (!row || row.organizationId !== organizationId) return null;
			const updated: IntegrationConnection = {
				...row,
				status: patch.status,
				credentialRef: patch.credentialRef ?? row.credentialRef,
				expiresAt: patch.expiresAt === undefined ? row.expiresAt : patch.expiresAt,
				refreshAfter: patch.refreshAfter === undefined ? row.refreshAfter : patch.refreshAfter,
				updatedAt: new Date().toISOString()
			};
			store.set(connectionId, updated);
			return updated;
		}
	};

	const deps: IntegrationDependencies = {
		connections,
		credentials: {
			store: vi.fn(),
			resolve: vi.fn(),
			seal: vi.fn(),
			open: vi.fn(),
			delete: vi.fn()
		},
		loadProvider: vi.fn()
	};
	return { deps, store };
}

describe('markRefreshDue', () => {
	it('makes the executor treat the next call as needing a new access token', async () => {
		const { deps, store } = createDeps(connection());
		expect(needsRefresh(store.get('connection-1')!)).toBe(false);

		const result = await markRefreshDue(deps, {
			organizationId: 'tenant-1',
			connectionId: 'connection-1'
		});

		expect(result.ok).toBe(true);
		expect(needsRefresh(store.get('connection-1')!)).toBe(true);
	});

	it('leaves the credentials and the status alone', async () => {
		const { deps, store } = createDeps(connection());

		await markRefreshDue(deps, { organizationId: 'tenant-1', connectionId: 'connection-1' });

		const stored = store.get('connection-1')!;
		expect(stored.credentialRef).toBe('cred_1');
		expect(stored.status).toBe('active');
		expect(deps.credentials.store).not.toHaveBeenCalled();
		expect(deps.credentials.delete).not.toHaveBeenCalled();
	});

	it('refuses a connection with no refreshable token', async () => {
		const { deps } = createDeps(connection({ authMode: 'api-key', refreshAfter: null }));

		const result = await markRefreshDue(deps, {
			organizationId: 'tenant-1',
			connectionId: 'connection-1'
		});

		expect(result).toEqual({
			ok: false,
			error: {
				code: 'invalid-request',
				message: 'This connection does not use a refreshable access token.',
				retryable: false
			}
		});
	});

	it('refuses a revoked connection', async () => {
		const { deps } = createDeps(connection({ status: 'revoked' }));

		const result = await markRefreshDue(deps, {
			organizationId: 'tenant-1',
			connectionId: 'connection-1'
		});

		expect(result.ok).toBe(false);
		if (result.ok) return;
		expect(result.error.code).toBe('authentication');
	});

	it('will not touch another tenant’s connection', async () => {
		const { deps, store } = createDeps(connection());
		const before = store.get('connection-1')!.refreshAfter;

		const result = await markRefreshDue(deps, {
			organizationId: 'tenant-2',
			connectionId: 'connection-1'
		});

		expect(result.ok).toBe(false);
		expect(store.get('connection-1')!.refreshAfter).toBe(before);
	});
});
