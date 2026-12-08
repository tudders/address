// The only server entry point for places. Routes import this and nothing deeper.
//
// Shape: `open(viewer, slug)` resolves the directory listing and the access decision ONCE, then
// hands back a handle whose methods talk to the place's home. A page with several sections pays
// for one directory read, not one per section (ADR 0003).

import { createPlaceHomes } from './adapters/cloudflare/place-homes';
import { createPlaceDirectory } from './adapters/d1/place-directory';
import { createPlace, type CreatePlaceInput, type CreatedPlace } from './application/create-place';
import type { PlacesDependencies } from './application/dependencies';
import { openPlace, type OpenedPlace } from './application/open-place';
import type { Result } from './application/result';
import type { PlaceListing, Viewer } from './domain/place';
import type { Page } from './domain/thread';

export {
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
		open: (viewer: Viewer, slug: string): Promise<Result<OpenedPlace>> =>
			openPlace(deps, viewer, slug)
	};
}

export type Places = ReturnType<typeof createPlaces>;
