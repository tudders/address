// `roleHasPermission` replaced a network round trip with an in-memory check, so these tests are what
// stands between the permission model and a silent regression: nothing else fails loudly if a role
// quietly gains or loses a statement.

import { describe, expect, it } from 'vitest';
import { roleHasPermission } from './access-control';

describe('roleHasPermission', () => {
	it('grants an admin the member and invitation actions the admin page gates on', () => {
		expect(roleHasPermission('admin', { member: ['update'] })).toBe(true);
		expect(roleHasPermission('admin', { member: ['delete'] })).toBe(true);
		expect(roleHasPermission('admin', { invitation: ['create'] })).toBe(true);
		expect(roleHasPermission('admin', { invitation: ['cancel'] })).toBe(true);
	});

	it('refuses a plain user every one of them', () => {
		expect(roleHasPermission('user', { member: ['update'] })).toBe(false);
		expect(roleHasPermission('user', { member: ['delete'] })).toBe(false);
		expect(roleHasPermission('user', { invitation: ['create'] })).toBe(false);
		expect(roleHasPermission('user', { invitation: ['cancel'] })).toBe(false);
	});

	it('gives a plain user the read access the product promises them', () => {
		expect(roleHasPermission('user', { billing: ['read'] })).toBe(true);
		expect(roleHasPermission('user', { connection: ['read'] })).toBe(true);
		expect(roleHasPermission('user', { billing: ['manage'] })).toBe(false);
		expect(roleHasPermission('user', { connection: ['revoke'] })).toBe(false);
	});

	it('requires every action listed, not merely one of them', () => {
		expect(roleHasPermission('user', { connection: ['read', 'revoke'] })).toBe(false);
		expect(roleHasPermission('admin', { connection: ['read', 'revoke'] })).toBe(true);
	});

	it('requires every resource listed', () => {
		expect(roleHasPermission('user', { billing: ['read'], member: ['update'] })).toBe(false);
	});
});
