// An opaque keyset cursor: base64url of `[timeMs, id]`, the last row of the previous page.
//
// Keyset paging is the only paging that stays O(page) however large a list grows: an OFFSET walks
// every skipped row, which is fine at 50 rows and ruinous at 50 million. Every list that can grow
// without bound (agents in an organisation, receipts in a home) pages this way.
//
// Anything that does not decode to that shape reads as "no cursor", which is the first page and never
// an error, so a stale or tampered cursor costs the caller a restart, not a failure.

export interface KeysetPosition {
	readonly at: Date;
	readonly id: string;
}

export interface Page<T> {
	readonly items: readonly T[];
	/** Pass back as `cursor` for the following page. Null on the last page. */
	readonly next: string | null;
}

export function encodeCursor(position: KeysetPosition): string {
	return btoa(JSON.stringify([position.at.getTime(), position.id]))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replace(/=+$/, '');
}

export function decodeCursor(cursor: string | null | undefined): KeysetPosition | null {
	if (!cursor) return null;
	try {
		const value: unknown = JSON.parse(atob(cursor.replaceAll('-', '+').replaceAll('_', '/')));
		if (
			Array.isArray(value) &&
			value.length === 2 &&
			Number.isSafeInteger(value[0]) &&
			typeof value[1] === 'string'
		) {
			return { at: new Date(value[0]), id: value[1] };
		}
	} catch {
		// Fall through: a malformed cursor is the first page.
	}
	return null;
}

/**
 * Turns `limit + 1` fetched rows into a page. Fetching one extra row is how the reader knows there is
 * a next page without a second query or a COUNT.
 */
export function pageFrom<T>(
	rows: readonly T[],
	limit: number,
	positionOf: (row: T) => KeysetPosition
): Page<T> {
	const items = rows.slice(0, limit);
	const last = items.at(-1);
	return { items, next: rows.length > limit && last ? encodeCursor(positionOf(last)) : null };
}
