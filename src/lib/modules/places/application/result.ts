import type { PlacesError } from '../domain/errors';

export type Result<T> = { ok: true; value: T } | { ok: false; error: PlacesError };

/** The HTTP status a refusal maps to. One table, shared by form actions and the JSON API. */
export function statusOf(error: PlacesError): number {
	switch (error.code) {
		case 'invalid_place':
		case 'invalid_post':
			return 400;
		case 'posting_refused':
			return 403;
		case 'not_found':
			return 404;
		case 'slug_taken':
		case 'conflict':
			return 409;
		case 'place_unavailable':
			return 503;
		default:
			return 500;
	}
}
