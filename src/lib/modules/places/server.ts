// The only server entry point for places. Routes import this and nothing deeper.
//
// Shape: `open(viewer, ref)` resolves the directory listing (by place id, or by label within the
// viewer's organisation) and the access decision ONCE, then hands back a handle whose methods talk
// to the place's home. A page with several sections pays for one directory read, not one per
// section (ADR 0003).
//
// Retry-safe writes (agents stage 6): `create` takes the `placeId` an action allocated and the
// action itself; the handle's `startThread` and `reply` take an action. The same actor, id, and
// hash gets the first result back; another hash is `conflict` (`ActionConflictError`).

import { createPlaceHomes } from './adapters/cloudflare/place-homes';
import { createPlaceDirectory } from './adapters/d1/place-directory';
import { createPlace, type CreatePlaceInput, type CreatedPlace } from './application/create-place';
import type { PlacesDependencies } from './application/dependencies';
import { openPlace, type OpenedPlace } from './application/open-place';
import type { Result } from './application/result';
import type { PlaceListing, Viewer } from './domain/place';
import type { Page } from './domain/thread';

export {
	ActionConflictError,
	InvalidPlaceError,
	InvalidPostError,
	PlaceNotFoundError,
	PlacesError,
	PlaceUnavailableError,
	PostingRefusedError,
	SlugTakenError
} from './domain/errors';
export type { CreatePlaceInput, CreatedPlace } from './application/create-place';
export type { OpenedPlace } from './application/open-place';
export type { PlaceAction } from './ports/place-homes';
export type { Result } from './application/result';
export { statusOf } from './application/result';

export function createPlaces(env: Env) {
	const deps: PlacesDependencies = {
		directory: createPlaceDirectory(env.DB),
		homes: createPlaceHomes(env.PLACE_HOME),
		newId: () => crypto.randomUUID(),
		now: () => new Date()
	};

	return {
		create: (input: CreatePlaceInput): Promise<Result<CreatedPlace>> => createPlace(deps, input),
		listForOrganisation: (organizationId: string): Promise<readonly PlaceListing[]> =>
			deps.directory.listForOrganisation(organizationId),
		listPublic: (cursor: string | null, limit: number): Promise<Page<PlaceListing>> =>
			deps.directory.listPublic(cursor, limit),
		/** `ref`: a place id, `place:<id>`, or a label in the viewer's organisation. */
		open: (viewer: Viewer, ref: string): Promise<Result<OpenedPlace>> =>
			openPlace(deps, viewer, ref)
	};
}

export type Places = ReturnType<typeof createPlaces>;
