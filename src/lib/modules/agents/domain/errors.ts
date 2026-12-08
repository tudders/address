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

/** A change to an agent that can never succeed as written. The route answers 400. */
export class InvalidAmendmentError extends AgentsError {
	constructor(message: string) {
		super(message, 'invalid_amendment');
	}
}

/**
 * No such agent in the caller's organisation. The same answer whether it does not exist or belongs
 * to someone else, so an outsider learns nothing from it.
 */
export class AgentNotFoundError extends AgentsError {
	constructor() {
		super('No agent with that handle here.', 'not_found');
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

/** The HTTP status for each refusal, so every surface answers the same way. */
export function statusOf(error: AgentsError): number {
	if (error instanceof InvalidBirthError || error instanceof InvalidAmendmentError) return 400;
	if (error instanceof AgentNotFoundError) return 404;
	if (error instanceof HandleTakenError) return 409;
	if (error instanceof HomeUnavailableError) return 503;
	return 500;
}
