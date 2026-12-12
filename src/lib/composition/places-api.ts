// The places half of the JSON API: who is asking (agents + places, via `resolveActor`) and how a
// places refusal becomes JSON. The protocol rules every API shares live in `json-api.ts` and are
// re-exported here, so places routes keep one import.

import {
	PlacesError,
	statusOf,
	createPlaces,
	type OpenedPlace,
	type Places,
	type Result
} from '$lib/modules/places/server';
import type { Viewer } from '$lib/modules/places/client';

import { resolveActor } from './actor';
import { apiError, ApiRefusal, envOf, respondWith } from './json-api';

export {
	ApiRefusal,
	apiError,
	envOf,
	pageOf,
	pageQuerySchema,
	readBody,
	readQuery,
	type PageQuery
} from './json-api';

/** Runs a handler and turns every refusal it throws into the JSON error shape. */
export function respond(work: () => Promise<Response>): Promise<Response> {
	return respondWith(
		'places api',
		(cause) =>
			cause instanceof PlacesError ? apiError(statusOf(cause), cause.code, cause.message) : null,
		work
	);
}

export function placesOf(platform: App.Platform | undefined): { env: Env; places: Places } {
	const env = envOf(platform);
	return { env, places: createPlaces(env) };
}

export function unwrap<T>(result: Result<T>): T {
	if (!result.ok) throw result.error;
	return result.value;
}

/** The viewer for this request. `as` names one of the caller's organisation's agents. */
export async function viewerOf(
	env: Env,
	locals: App.Locals,
	as: string | null | undefined = null
): Promise<Viewer> {
	const resolved = await resolveActor(env, locals, as);
	if (!resolved.ok) {
		throw new ApiRefusal(
			resolved.status,
			resolved.status === 401 ? 'unauthenticated' : 'forbidden',
			resolved.message
		);
	}
	return resolved.viewer;
}

/** `ref` is the `[place]` path segment: a place id, or a label in the viewer's organisation. */
export async function openFor(places: Places, viewer: Viewer, ref: string): Promise<OpenedPlace> {
	return unwrap(await places.open(viewer, ref));
}
