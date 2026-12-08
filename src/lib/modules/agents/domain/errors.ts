export class AgentsError extends Error {
	constructor(
		message: string,
		readonly code: string
	) {
		super(message);
		this.name = new.target.name;
	}
}

/** A birth request that can never succeed as written. The route answers 400. */
export class InvalidBirthError extends AgentsError {
	constructor(message: string) {
		super(message, 'invalid_birth');
	}
}

/**
 * The handle already belongs to an agent, in this organisation or any other. Handles are global and
 * permanent: an address never changes hands.
 */
export class HandleTakenError extends AgentsError {
	constructor(handle: string) {
		super(`The handle "${handle}" is taken. Choose another.`, 'handle_taken');
	}
}

/** The directory lists an agent whose home could not be reached or opened. Transient: retry. */
export class HomeUnavailableError extends AgentsError {
	constructor(reason: string) {
		super(`The agent's home could not be opened: ${reason}`, 'home_unavailable');
	}
}
