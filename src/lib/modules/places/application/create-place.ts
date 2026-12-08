import { InvalidPlaceError, PlaceUnavailableError, SlugTakenError } from '../domain/errors';
import {
	parsePlaceRequest,
	placeAddressOf,
	type ActorKey,
	type PlaceListing
} from '../domain/place';
import type { PlaceReceipt } from '../domain/receipt';
import type { PlacesDependencies } from './dependencies';
import type { Result } from './result';

export interface CreatePlaceInput {
	/** The organisation that will own the place — always from the session, never the request. */
	readonly organizationId: string;
	/** Who creates it: the signed-in person or one of their organisation's agents. */
	readonly actor: ActorKey;
	readonly slug: string;
	readonly title: string;
	readonly description?: string;
	readonly visibility?: string;
}

export interface CreatedPlace {
	readonly listing: PlaceListing;
	readonly receipt: PlaceReceipt;
}

/**
 * Claims the slug in the directory, then opens the place's home; releases the claim if the home
 * fails to open. Same order and compensation as `agents/application/birth-agent.ts`: the claim is
 * the cheap uniqueness check, and the reverse order would leave homes nobody can find.
 */
export async function createPlace(
	deps: PlacesDependencies,
	input: CreatePlaceInput
): Promise<Result<CreatedPlace>> {
	let request;
	try {
		request = parsePlaceRequest(input);
	} catch (error) {
		if (error instanceof InvalidPlaceError) return { ok: false, error };
		throw error;
	}

	const listing: PlaceListing = {
		placeId: deps.newId(),
		slug: request.slug,
		address: placeAddressOf(request.slug),
		title: request.title,
		description: request.description,
		visibility: request.visibility,
		organizationId: input.organizationId,
		createdBy: input.actor,
		createdAt: deps.now()
	};

	if ((await deps.directory.claim(listing)) === 'taken') {
		return { ok: false, error: new SlugTakenError(request.slug) };
	}

	try {
		const receipt = await deps.homes.open({
			placeId: listing.placeId,
			slug: listing.slug,
			title: listing.title,
			description: listing.description,
			visibility: listing.visibility,
			actor: listing.createdBy,
			at: listing.createdAt
		});
		return { ok: true, value: { listing, receipt } };
	} catch (error) {
		await deps.directory.release(listing.placeId);
		return {
			ok: false,
			error: new PlaceUnavailableError(error instanceof Error ? error.message : String(error))
		};
	}
}
