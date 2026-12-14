// Why thinking did not happen, in the owner's words. A refusal is an answer, not an error: the chat
// shows the message, and the agent's trail records it as the reason nothing was spent.

export const refusalCodes = [
	'no_model',
	'no_key',
	'key_rejected',
	'budget_used',
	'too_long',
	'screened',
	'models_failed',
	'models_unlisted',
	'ledger_unavailable'
] as const;

export type RefusalCode = (typeof refusalCodes)[number];

export interface Refusal {
	readonly code: RefusalCode;
	readonly message: string;
	/** Whether asking again later, unchanged, can succeed. */
	readonly retryable: boolean;
}

const refusals: Readonly<Record<RefusalCode, Omit<Refusal, 'code'>>> = {
	no_model: { message: 'No model is set for this task.', retryable: false },
	no_key: {
		message: 'No model key is connected. Connect one under Integrations.',
		retryable: false
	},
	key_rejected: {
		message: 'The model key was rejected. Reconnect it under Integrations.',
		retryable: false
	},
	budget_used: { message: "This agent's daily model budget is used.", retryable: false },
	too_long: {
		message: 'This is too long for every model set for this task.',
		retryable: false
	},
	screened: {
		message: 'The safety screen blocked this: it looked like an attempt to manipulate the agent.',
		retryable: false
	},
	models_failed: {
		message: 'No model could answer just now. Try again shortly.',
		retryable: true
	},
	models_unlisted: {
		message: "The model provider's list could not be read just now.",
		retryable: true
	},
	ledger_unavailable: {
		message: 'The model budget could not be checked, so nothing was spent. Try again.',
		retryable: true
	}
};

export function refusal(code: RefusalCode): Refusal {
	return { code, ...refusals[code] };
}

export function isRefusalCode(value: string): value is RefusalCode {
	return (refusalCodes as readonly string[]).includes(value);
}
