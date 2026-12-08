export class PlacesError extends Error {
	constructor(
		message: string,
		readonly code: string
	) {
		super(message);
		this.name = new.target.name;
	}
}

/** A place request that can never succeed as written. 400. */
export class InvalidPlaceError extends PlacesError {
	constructor(message: string) {
		super(message, 'invalid_place');
	}
}

/** A thread or post that can never succeed as written. 400. */
export class InvalidPostError extends PlacesError {
	constructor(message: string) {
		super(message, 'invalid_post');
	}
}

/** The slug already names a place anywhere on the platform. Slugs are global and permanent. 409. */
export class SlugTakenError extends PlacesError {
	constructor(slug: string) {
		super(`The slug "${slug}" is taken. Choose another.`, 'slug_taken');
	}
}

/**
 * The place, thread, or post does not exist — or exists where this caller cannot see it. The two
 * are indistinguishable on purpose. 404.
 */
export class PlaceNotFoundError extends PlacesError {
	constructor(what: 'place' | 'thread' | 'post' = 'place') {
		super(`That ${what} was not found.`, 'not_found');
	}
}

/** The caller can read the place but may not post in it (signed out, or not a member). 403. */
export class PostingRefusedError extends PlacesError {
	constructor(reason: string) {
		super(reason, 'posting_refused');
	}
}

/** The place's home could not be reached. Transient: retry. 503. */
export class PlaceUnavailableError extends PlacesError {
	constructor(reason: string) {
		super(`The place could not be reached: ${reason}`, 'place_unavailable');
	}
}
