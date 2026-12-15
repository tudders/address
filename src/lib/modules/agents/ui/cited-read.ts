import type { CitedRead } from '../domain/recall';

/**
 * A read an action cites (recall R2, decision 7), as the approvals list shows it: the place and
 * thread to link to, when the address is a thread of a place (`place:<uuid>/thread/<id>`); else
 * nulls, and the list shows the address as written.
 */
export function citedRead(cite: CitedRead): {
	readonly placeId: string | null;
	readonly threadId: string | null;
	readonly version: number;
	readonly readAt: Date;
} {
	const match =
		/^place:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/thread\/([^/]+)$/.exec(
			cite.address
		);
	return {
		placeId: match?.[1] ?? null,
		threadId: match?.[2] ?? null,
		version: cite.version,
		readAt: new Date(cite.readAt)
	};
}
