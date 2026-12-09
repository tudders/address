// Errors are for requests that can never succeed as written and for stores that could not be
// reached. A thought that was refused (no key, budget used) is not an error: `think` returns it.

export class ThinkingError extends Error {
	constructor(
		message: string,
		readonly code: string
	) {
		super(message);
		this.name = new.target.name;
	}
}

/** Settings an owner sent that break a rule. The route answers 400 with the message. */
export class InvalidSettingsError extends ThinkingError {
	constructor(message: string) {
		super(message, 'invalid_settings');
	}
}

/** A thought asked for in a way that can never work: no messages, or a malformed task kind. */
export class InvalidThoughtError extends ThinkingError {
	constructor(message: string) {
		super(message, 'invalid_thought');
	}
}

/** The organisation's ledger could not be reached. Transient: retry. */
export class LedgerUnavailableError extends ThinkingError {
	constructor() {
		super('Model usage could not be read just now. Try again.', 'ledger_unavailable');
	}
}

/** The HTTP status for each error, so every surface answers the same way. */
export function statusOf(error: ThinkingError): number {
	if (error instanceof InvalidSettingsError || error instanceof InvalidThoughtError) return 400;
	if (error instanceof LedgerUnavailableError) return 503;
	return 500;
}
