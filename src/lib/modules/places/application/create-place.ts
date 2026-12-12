import {
	ActionConflictError,
	InvalidPlaceError,
	PlaceUnavailableError,
	SlugTakenError
} from '../domain/errors';
import {
	parsePlaceRequest,
	placeAddressOf,
	type ActorKey,
	type PlaceListing
} from '../domain/place';
import type { PlaceReceipt } from '../domain/receipt';
import type { PlaceAction, PlaceOpening } from '../ports/place-homes';
import type { PlacesDependencies } from './dependencies';
import type { Result } from './result';

export interface CreatePlaceInput {
	/** The organisation that will own the place — always from the session, never the request. */
	readonly organizationId: string;
	/** Who creates it: the signed-in person or one of their organisation's agents. */
	readonly actor: ActorKey;
	/** Optional label, unique within the organisation. Absent or blank: reached by id only. */
	readonly slug?: string | null;
	readonly title: string;
	readonly description?: string;
	readonly visibility?: string;
	/** The id an action allocated, so every attempt names the same place. A fresh one otherwise. */
	readonly placeId?: string;
	/** The caller's action, committed by the place with its `create` receipt. */
	readonly action?: PlaceAction;
	/** When the label already names a place in the organisation: refuse (default), or answer it. */
	readonly ifLabelTaken?: 'refuse' | 'reuse';
}

export interface CreatedPlace {
	readonly listing: PlaceListing;
	/** The place's `create` receipt. Null only when an existing place was reused: it wrote nothing. */
	readonly receipt: PlaceReceipt | null;
	/** True when the label named a place already, and `ifLabelTaken: 'reuse'` answered with it. */
	readonly reused: boolean;
}

function unreachable(error: unknown): PlaceUnavailableError {
	return new PlaceUnavailableError(error instanceof Error ? error.message : String(error));
}

/**
 * Claims the place in the directory, then opens its home; releases the claim only once it knows the
 * home never opened. Same order and compensation as `agents/application/birth-agent.ts`: the claim
 * is the cheap uniqueness check, and the reverse order would leave homes nobody can find.
 *
 * Safe to retry with the same `placeId` and action: a listed id goes straight to the home, whose
 * `open` answers with its first receipt, and a changed input is `conflict`.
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

	const placeId = input.placeId ?? deps.newId();
	const listing: PlaceListing = {
		placeId,
		slug: request.slug,
		address: placeAddressOf(placeId),
		title: request.title,
		description: request.description,
		visibility: request.visibility,
		organizationId: input.organizationId,
		createdBy: input.actor,
		createdAt: deps.now()
	};

	const claim = await deps.directory.claim(listing);

	if (claim === 'taken') {
		// Only a label can be taken; a place without one always claims or exists.
		const slug = request.slug ?? '';
		if (input.ifLabelTaken === 'reuse') {
			const existing = await deps.directory.findBySlug(slug, input.organizationId);
			if (existing && existing.organizationId === input.organizationId) {
				return { ok: true, value: { listing: existing, receipt: null, reused: true } };
			}
		}
		return { ok: false, error: new SlugTakenError(slug) };
	}

	// A retry of a creation whose listing landed. Only the same organisation may continue it; the
	// listing written first stays the truth, and the home reconciles the rest.
	let listed = listing;
	if (claim === 'exists') {
		const existing = await deps.directory.findById(placeId);
		if (!existing || existing.organizationId !== input.organizationId) {
			return { ok: false, error: new PlaceUnavailableError('that place id is already in use.') };
		}
		listed = existing;
	}

	const opening: PlaceOpening = {
		placeId,
		slug: listed.slug,
		title: listed.title,
		description: listed.description,
		visibility: listed.visibility,
		actor: listed.createdBy,
		at: listed.createdAt,
		action: input.action
	};

	try {
		const opened = await deps.homes.open(opening);
		if (!opened.ok) return { ok: false, error: new ActionConflictError() };
		return { ok: true, value: { listing: listed, receipt: opened.receipt, reused: false } };
	} catch (error) {
		// The home may have committed before the call failed. Ask it before releasing anything: a
		// home that opened is a success, and a listing that predates this call is never released.
		const reconciled = await reconcile(deps, opening);
		if (reconciled === 'conflict') return { ok: false, error: new ActionConflictError() };
		if (reconciled === 'opened') return { ok: false, error: unreachable(error) };
		if (reconciled) {
			return { ok: true, value: { listing: listed, receipt: reconciled, reused: false } };
		}
		if (claim === 'claimed') await deps.directory.release(placeId);
		return { ok: false, error: unreachable(error) };
	}
}

/**
 * After an open that threw: the first receipt when the home did open; `opened` when it did but its
 * receipt cannot be read back yet (keep the claim; a retry finishes it); null when it did not, or
 * cannot be asked (release it: a retry with the same id claims again, and the open is idempotent).
 * Re-opening only ever reads back what was committed.
 */
async function reconcile(
	deps: PlacesDependencies,
	opening: PlaceOpening
): Promise<PlaceReceipt | 'opened' | 'conflict' | null> {
	let profile;
	try {
		profile = await deps.homes.profile(opening.placeId);
	} catch {
		return null;
	}
	if (!profile) return null;
	try {
		const again = await deps.homes.open(opening);
		return again.ok ? again.receipt : 'conflict';
	} catch {
		return 'opened';
	}
}
