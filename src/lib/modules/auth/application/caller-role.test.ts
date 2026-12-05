// The resolver exists to stop identity being proved once per section. These tests assert the
// count, because that is the property that regresses silently — everything still works when the
// role is looked up five times, it is just slow in a way no assertion would otherwise catch.

import { describe, expect, it, vi } from 'vitest';
import { createCallerRoleResolver } from './caller-role';
import type { OrganisationRole } from '../domain/role';

function lookupReturning(role: OrganisationRole | null, delayMs = 0) {
	return vi.fn(
		() => new Promise<OrganisationRole | null>((r) => setTimeout(() => r(role), delayMs))
	);
}

describe('createCallerRoleResolver', () => {
	it('looks the role up once however many times it is asked', async () => {
		const lookup = lookupReturning('admin');
		const resolve = createCallerRoleResolver(lookup);

		expect(await resolve()).toBe('admin');
		expect(await resolve()).toBe('admin');
		expect(await resolve()).toBe('admin');
		expect(lookup).toHaveBeenCalledTimes(1);
	});

	it('looks it up once when parallel sections all ask before any answer arrives', async () => {
		// The realistic shape under ADR 0003: three sections start together. Memoising the resolved
		// value rather than the in-flight promise would let all three start their own lookup.
		const lookup = lookupReturning('admin', 5);
		const resolve = createCallerRoleResolver(lookup);

		const results = await Promise.all([resolve(), resolve(), resolve()]);

		expect(results).toEqual(['admin', 'admin', 'admin']);
		expect(lookup).toHaveBeenCalledTimes(1);
	});

	it('never looks the role up when the session already carries it', async () => {
		const lookup = lookupReturning('admin');
		const resolve = createCallerRoleResolver(lookup, 'user');

		expect(await resolve()).toBe('user');
		expect(await resolve()).toBe('user');
		expect(lookup).not.toHaveBeenCalled();
	});

	it('ignores a session value that is not a role this product defines', async () => {
		// A stale session written before the vocabulary changed, or a value from a path we do not
		// control. Falling back to a lookup is the safe reading; trusting it is not.
		for (const nonsense of ['owner', '', null, undefined, 42, { role: 'admin' }]) {
			const lookup = lookupReturning('user');
			const resolve = createCallerRoleResolver(lookup, nonsense);

			expect(await resolve()).toBe('user');
			expect(lookup).toHaveBeenCalledTimes(1);
		}
	});

	it('reports no role rather than throwing when the caller is not a member', async () => {
		const lookup = lookupReturning(null);
		const resolve = createCallerRoleResolver(lookup);

		expect(await resolve()).toBeNull();
		expect(lookup).toHaveBeenCalledTimes(1);
	});
});
