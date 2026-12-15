import { durableObject } from '$lib/platform/cloudflare/durable-objects';
import type { PlaceHomes } from '../../ports/place-homes';

// Every place's home is the Durable Object named by its place id. There is no provisioning: the
// first call to a name creates the object, and `open` gives it its identity.
export function createPlaceHomes(namespace: Env['PLACE_HOME']): PlaceHomes {
	const home = (placeId: string) => durableObject(namespace, placeId);

	return {
		open: (opening) => home(opening.placeId).open(opening),
		profile: (placeId) => home(placeId).profile(),
		threads: (placeId, cursor, limit) => home(placeId).threads(cursor, limit),
		thread: (placeId, threadId, cursor, limit, after) =>
			home(placeId).thread(threadId, cursor, limit, after ?? null),
		startThread: (placeId, start) => home(placeId).startThread(start),
		reply: (placeId, reply) => home(placeId).reply(reply),
		receipts: (placeId, limit) => home(placeId).receipts(limit)
	};
}
