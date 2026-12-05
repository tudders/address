// D1 read replication: serving reads from the replica nearest this Worker instead of the primary.
//
// Replication was already enabled on the database (`read_replication.mode: auto`), and Cloudflare
// keeps a replica in every supported region — including OC, next door to where this app's users
// are. None of that applied, because Cloudflare's rule is blunt: "To use read replication, you must
// use the D1 Sessions API, otherwise all queries will continue to be executed only by the primary
// database." Without a session, every query travelled to the primary in WNAM past an idle local
// replica, which is why each one cost ~210ms regardless of what it did — `count(*)` on a one-row
// table measured the same as an indexed lookup (docs/diag/fetch people.png).
//
// Writes are unaffected: they always go to the primary. Only the read path moves.

/**
 * Where the caller's read position is kept between requests.
 *
 * A replica may be slightly behind the primary. Left alone, that shows up as a user inviting
 * someone and then not seeing them in the list that renders immediately afterwards. The bookmark is
 * D1's answer: it names a point in the write history, and a session opened with it will only read
 * from a replica that has caught up to that point. So the cookie is not an optimisation — it is
 * what makes replicated reads safe to show to the person who just wrote.
 */
export const D1_BOOKMARK_COOKIE = 'd1_bookmark';

/**
 * Five minutes. Long enough to cover the read-after-write window that motivates the bookmark at
 * all, short enough that a session does not carry a stale position around indefinitely. An older
 * bookmark is not dangerous — every replica will long since have passed it — merely useless.
 */
const BOOKMARK_MAX_AGE_SECONDS = 300;

/**
 * A bookmark is opaque, so this is a shape check rather than validation: enough to reject a
 * truncated or tampered cookie before it reaches D1. A bad bookmark would otherwise fail on the
 * first query rather than here, which is far harder to recover from than simply ignoring it.
 */
function looksLikeBookmark(value: string | undefined): value is string {
	return (
		typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\s;]/.test(value)
	);
}

/**
 * Opens a session for this request.
 *
 * `first-unconstrained` lets the first query go straight to the nearest replica, which is the whole
 * point. When the caller carries a bookmark, that is used instead so their own writes are visible.
 */
export function openDatabaseSession(d1: D1Database, bookmark?: string): D1DatabaseSession {
	return d1.withSession(looksLikeBookmark(bookmark) ? bookmark : 'first-unconstrained');
}

/**
 * Remembers the raw binding the first time a platform object is seen, and hands it back on every
 * later request rather than whatever the previous one left in `env.DB`.
 *
 * This exists because `platform` is per-request in production and shared in development, and the
 * substitution below cannot tell the difference. `adapter-cloudflare` builds a fresh platform
 * literal for each request in the deployed Worker (`files/worker.js:101`), so replacing its `env`
 * dies with the request. Its dev emulation memoises **one** platform object and hands the same one
 * to every request (`adapter-cloudflare/index.js:205`) — so request 1's session was still sitting in
 * `platform.env.DB` when request 2 arrived, and a `D1DatabaseSession` has no `withSession`. Every
 * request after the first died with `TypeError: d1.withSession is not a function`, on any route,
 * before it reached a load. It was never a gap in Miniflare's D1 emulation: `getPlatformProxy`
 * proxies `withSession` and returns a working session.
 *
 * Kept on the platform object under a registered symbol rather than in a module-level `WeakMap`,
 * because in development this module is re-evaluated on every edit while the platform object is not:
 * a `WeakMap` would be emptied by a hot reload and then re-remember the substituted session as
 * though it were the binding. `Symbol.for` survives that — the same key comes back from the global
 * registry — and the property is invisible to enumeration, `JSON.stringify`, and spread, so
 * `withDatabaseSession` still copies exactly the bindings it did before.
 *
 * The dev sharing has one residue this cannot remove: two overlapping requests each substitute into
 * the same platform object, so one may read through the other's session. Both are sessions on the
 * same local database with no replicas behind it, so locally this changes nothing observable.
 */
const RAW_DATABASE = Symbol.for('platform.database.raw-binding');

export function rawDatabase(platform: { env: Env }): D1Database {
	const holder = platform as { env: Env; [RAW_DATABASE]?: D1Database };
	if (holder[RAW_DATABASE]) return holder[RAW_DATABASE];

	Object.defineProperty(holder, RAW_DATABASE, {
		value: platform.env.DB,
		enumerable: false,
		writable: false,
		configurable: false
	});
	return platform.env.DB;
}

/**
 * Substitutes the session for the raw binding, so every module reads through the replica without
 * knowing this file exists.
 *
 * Returns a NEW env object and never mutates the one passed in. `platform.env` is the Worker's
 * shared environment, reused across every request in the isolate — assigning into it would leak one
 * request's session into another's. What changes is the reference held by the `platform` object, not
 * the environment itself. In production that object is per-request, so the substitution dies with
 * the request; in development it is shared, which is what `rawDatabase` above is for.
 *
 * The cast is sound: drizzle drives D1 through `prepare` and `batch`, and a session provides both.
 * It does not provide `exec` or `dump`; nothing outside tests calls those, and a session is
 * deliberately not offered to code that would.
 */
export function withDatabaseSession(env: Env, session: D1DatabaseSession): Env {
	return { ...env, DB: session as unknown as D1Database };
}

/**
 * Records where this request read to, for the next one to resume from.
 *
 * Appended to the response directly rather than through `event.cookies`: the bookmark only exists
 * once the queries have run, which is after `resolve()` has already produced the response.
 */
export function appendBookmarkCookie(
	response: Response,
	session: D1DatabaseSession,
	secure: boolean
): void {
	const bookmark = session.getBookmark();
	if (!bookmark) return;

	const attributes = [
		`${D1_BOOKMARK_COOKIE}=${encodeURIComponent(bookmark)}`,
		'Path=/',
		'HttpOnly',
		'SameSite=Lax',
		`Max-Age=${BOOKMARK_MAX_AGE_SECONDS}`
	];
	if (secure) attributes.push('Secure');

	response.headers.append('set-cookie', attributes.join('; '));
}
