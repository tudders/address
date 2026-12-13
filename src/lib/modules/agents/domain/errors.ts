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

/** A message that can never be delivered as written. The route answers 400. */
export class InvalidMessageError extends AgentsError {
	constructor(message: string) {
		super(message, 'invalid_message');
	}
}

/**
 * A `clientId` already used for a different message to this agent. A retry carries the same body;
 * a different body under the same id is a client bug, and silently answering with the old message
 * would lose what the owner just wrote.
 */
export class ClientIdConflictError extends AgentsError {
	constructor() {
		super(
			'That clientId was already used for a different message. Send a new clientId.',
			'client_id_conflict'
		);
	}
}

/**
 * No such agent in the caller's organisation. The same answer whether it does not exist or belongs
 * to someone else, so an outsider learns nothing from it.
 */
export class AgentNotFoundError extends AgentsError {
	constructor() {
		super('No agent with that id here.', 'not_found');
	}
}

/** The organisation already has as many agents as it may birth. Nothing was made. */
export class AgentLimitError extends AgentsError {
	constructor(limit: number) {
		super(`An organisation can have at most ${limit} agents for now.`, 'agent_limit');
	}
}

/** A request to issue a mail address that can never succeed as written. The route answers 400. */
export class InvalidAddressRequestError extends AgentsError {
	constructor(message: string) {
		super(message, 'invalid_address');
	}
}

/** No such issued address in this agent's home. */
export class AddressNotFoundError extends AgentsError {
	constructor() {
		super('This agent has issued no address with that id.', 'not_found');
	}
}

/** The directory lists an agent whose home could not be reached or opened. Transient: retry. */
export class HomeUnavailableError extends AgentsError {
	constructor(reason: string) {
		super(`The agent's home could not be opened: ${reason}`, 'home_unavailable');
	}
}

/** An inbox search or filter that can never be answered as written. The route answers 400. */
export class InvalidInboxQueryError extends AgentsError {
	constructor(message: string) {
		super(message, 'invalid_query');
	}
}

/** No such item in this agent's inbox. */
export class ItemNotFoundError extends AgentsError {
	constructor() {
		super('No item with that id in this inbox.', 'not_found');
	}
}

/**
 * A webhook for an agent whose owner hasn't made it a signing secret yet. Permanent until they do,
 * so the sender is told to stop (400), not to retry.
 */
export class HookNotConfiguredError extends AgentsError {
	constructor() {
		super(
			"This agent has no webhook secret yet. Its owner makes one on the agent's page.",
			'hook_not_configured'
		);
	}
}

/** A hook request that can never be issued as written (agents stage 7). The route answers 400. */
export class InvalidHookRequestError extends AgentsError {
	constructor(message: string) {
		super(message, 'invalid_hook');
	}
}

/** No hook with that id in this agent's home. */
export class HookNotFoundError extends AgentsError {
	constructor() {
		super('This agent has no webhook with that id.', 'hook_not_found');
	}
}

/** The signature doesn't match the payload under the agent's secret. Nothing is stored. */
export class InvalidSignatureError extends AgentsError {
	constructor(reason: string) {
		super(`The webhook signature is not valid: ${reason}.`, 'invalid_signature');
	}
}

/** An arrival that can never be stored as sent: too large, or not the shape its channel promises. */
export class InvalidArrivalError extends AgentsError {
	constructor(
		message: string,
		readonly tooLarge = false
	) {
		super(message, tooLarge ? 'payload_too_large' : 'invalid_arrival');
	}
}

/**
 * A birth `clientId` already used by this member for a different name or purpose. A retry carries
 * the same body; anything else is a new agent and needs a new id.
 */
export class BirthConflictError extends AgentsError {
	constructor() {
		super(
			'That clientId was already used to birth an agent with a different name or purpose. Send a new clientId.',
			'conflict'
		);
	}
}

/** No such approval in this agent's home. */
export class ApprovalNotFoundError extends AgentsError {
	constructor() {
		super('This agent has no approval with that id.', 'not_found');
	}
}

/** The approval was already resolved the other way. The first decision stands. */
export class ApprovalConflictError extends AgentsError {
	constructor() {
		super('This approval was already decided the other way.', 'conflict');
	}
}

/**
 * A chat cursor the home never gave out for this conversation (agents stage 8): unreadable, the wrong
 * kind, another agent's, or ahead of the feed. Refused, never read as "from the start", so a bad
 * cursor cannot replay the whole conversation.
 */
export class InvalidCursorError extends AgentsError {
	constructor() {
		super(
			'That cursor did not come from this conversation. Start again from the latest messages.',
			'invalid_cursor'
		);
	}
}

/** The HTTP status for each refusal, so every surface answers the same way. */
export function statusOf(error: AgentsError): number {
	if (
		error instanceof InvalidCursorError ||
		error instanceof InvalidBirthError ||
		error instanceof InvalidAmendmentError ||
		error instanceof InvalidMessageError ||
		error instanceof InvalidInboxQueryError ||
		error instanceof InvalidAddressRequestError ||
		error instanceof HookNotConfiguredError ||
		error instanceof InvalidSignatureError ||
		error instanceof InvalidHookRequestError
	)
		return 400;
	if (error instanceof InvalidArrivalError) return error.tooLarge ? 413 : 400;
	if (
		error instanceof AgentNotFoundError ||
		error instanceof ItemNotFoundError ||
		error instanceof AddressNotFoundError ||
		error instanceof ApprovalNotFoundError ||
		error instanceof HookNotFoundError
	)
		return 404;
	if (error instanceof AgentLimitError) return 403;
	if (
		error instanceof ClientIdConflictError ||
		error instanceof BirthConflictError ||
		error instanceof ApprovalConflictError
	)
		return 409;
	if (error instanceof HomeUnavailableError) return 503;
	return 500;
}
