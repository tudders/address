// The bookmark plumbing is small and almost invisible in review, which is why it is tested: a
// mistake here either leaks one request's database session into another's, or silently drops the
// read-after-write guarantee and shows a user a list missing the row they just created.

import { describe, expect, it, vi } from 'vitest';
import {
	D1_BOOKMARK_COOKIE,
	appendBookmarkCookie,
	openDatabaseSession,
	rawDatabase,
	withDatabaseSession
} from './session';

function d1Returning(): { d1: D1Database; withSession: ReturnType<typeof vi.fn> } {
	const withSession = vi.fn(() => ({}) as D1DatabaseSession);
	return { d1: { withSession } as unknown as D1Database, withSession };
}

function sessionWithBookmark(bookmark: string | null): D1DatabaseSession {
	return { getBookmark: () => bookmark } as unknown as D1DatabaseSession;
}

describe('openDatabaseSession', () => {
	it('goes straight to the nearest replica when the caller has no read position', () => {
		const { d1, withSession } = d1Returning();
		openDatabaseSession(d1, undefined);
		expect(withSession).toHaveBeenCalledWith('first-unconstrained');
	});

	it('resumes from the caller’s bookmark so their own writes are visible', () => {
		const { d1, withSession } = d1Returning();
		openDatabaseSession(d1, 'abc123-bookmark');
		expect(withSession).toHaveBeenCalledWith('abc123-bookmark');
	});

	it('ignores a malformed bookmark rather than letting it fail on the first query', () => {
		// A cookie can be truncated, padded, or tampered with. Rejecting it here degrades to a
		// possibly-stale read; passing it through would surface as an error deep in an unrelated
		// query, which is far harder to trace back to its cause.
		for (const bad of ['', ' ', 'has space', 'has;semicolon', 'x'.repeat(257)]) {
			const { d1, withSession } = d1Returning();
			openDatabaseSession(d1, bad);
			expect(withSession).toHaveBeenCalledWith('first-unconstrained');
		}
	});
});

describe('rawDatabase', () => {
	it('keeps returning the binding after a session has been substituted over it', () => {
		// The development platform object is shared by every request, so by the time the second one
		// arrives `env.DB` holds the first one's session. Reading it directly is what produced
		// `TypeError: d1.withSession is not a function` on every request after the first.
		const { d1 } = d1Returning();
		const platform = { env: { DB: d1 } as unknown as Env };

		const first = openDatabaseSession(rawDatabase(platform), undefined);
		platform.env = withDatabaseSession(platform.env, first);

		expect(rawDatabase(platform)).toBe(d1);
		expect(() => openDatabaseSession(rawDatabase(platform), undefined)).not.toThrow();
	});

	it('opens each request its own session rather than reusing the last one', () => {
		const { d1, withSession } = d1Returning();
		const platform = { env: { DB: d1 } as unknown as Env };

		const first = openDatabaseSession(rawDatabase(platform), undefined);
		platform.env = withDatabaseSession(platform.env, first);
		const second = openDatabaseSession(rawDatabase(platform), undefined);

		expect(second).not.toBe(first);
		expect(withSession).toHaveBeenCalledTimes(2);
	});

	it('survives this module being re-evaluated, as it is on every edit in development', async () => {
		// A module-level WeakMap would be empty after a hot reload while the platform object still
		// held the substituted session, and would then remember that session as the binding.
		const { d1 } = d1Returning();
		const platform = { env: { DB: d1 } as unknown as Env };

		rawDatabase(platform);
		platform.env = withDatabaseSession(platform.env, {} as D1DatabaseSession);

		vi.resetModules();
		const reloaded = await import('./session');

		// Guards the guard: if the reload were a no-op the assertion below would pass for the wrong
		// reason, which is the failure mode this whole file exists to avoid.
		expect(reloaded.rawDatabase).not.toBe(rawDatabase);
		expect(reloaded.rawDatabase(platform)).toBe(d1);
	});

	it('reads a fresh binding for a platform object it has not seen before', () => {
		// Production hands `handle` a new platform literal per request; nothing may be carried over
		// from the last one.
		const { d1: firstD1 } = d1Returning();
		const { d1: secondD1 } = d1Returning();

		expect(rawDatabase({ env: { DB: firstD1 } as unknown as Env })).toBe(firstD1);
		expect(rawDatabase({ env: { DB: secondD1 } as unknown as Env })).toBe(secondD1);
	});
});

describe('withDatabaseSession', () => {
	it('never mutates the environment it is given', () => {
		// `platform.env` is shared across every request in the isolate. Writing into it would leak
		// one caller's session — and therefore their read position — into another's request.
		const original = { DB: 'primary-binding', OTHER: 'kept' } as unknown as Env;
		const session = {} as D1DatabaseSession;

		const substituted = withDatabaseSession(original, session);

		expect(substituted).not.toBe(original);
		expect((original as unknown as { DB: string }).DB).toBe('primary-binding');
		expect(substituted.DB).toBe(session as unknown as D1Database);
	});

	it('carries every other binding across untouched', () => {
		const original = { DB: 'primary', AUTH_KV: 'kv', FILES: 'r2' } as unknown as Env;
		const substituted = withDatabaseSession(original, {} as D1DatabaseSession);

		expect(substituted.AUTH_KV).toBe('kv' as unknown as KVNamespace);
		expect(substituted.FILES).toBe('r2' as unknown as R2Bucket);
	});
});

describe('appendBookmarkCookie', () => {
	it('records the read position for the next request to resume from', () => {
		const response = new Response(null);
		appendBookmarkCookie(response, sessionWithBookmark('bookmark-value'), true);

		const header = response.headers.get('set-cookie') ?? '';
		expect(header).toContain(`${D1_BOOKMARK_COOKIE}=bookmark-value`);
		expect(header).toContain('HttpOnly');
		expect(header).toContain('SameSite=Lax');
		expect(header).toContain('Secure');
	});

	it('omits Secure over plain http so local development still round-trips the cookie', () => {
		const response = new Response(null);
		appendBookmarkCookie(response, sessionWithBookmark('bookmark-value'), false);
		expect(response.headers.get('set-cookie')).not.toContain('Secure');
	});

	it('writes nothing when no query ran, rather than clearing the position', () => {
		const response = new Response(null);
		appendBookmarkCookie(response, sessionWithBookmark(null), true);
		expect(response.headers.get('set-cookie')).toBeNull();
	});

	it('appends, so it cannot discard cookies the response already carries', () => {
		// Auth sets session cookies on this same response. Replacing the header instead of appending
		// would sign the user out as a side effect of reading from a replica.
		const response = new Response(null);
		response.headers.append('set-cookie', 'session=abc; Path=/');
		appendBookmarkCookie(response, sessionWithBookmark('bookmark-value'), true);

		const all = response.headers.getSetCookie();
		expect(all).toHaveLength(2);
		expect(all[0]).toContain('session=abc');
	});
});
