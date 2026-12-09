export type IntegrationFailure = {
	/**
	 * `blocked`: a content policy in the path (e.g. an AI Gateway guardrail) refused the request or the
	 * response. Not retryable as sent.
	 */
	code:
		| 'authentication'
		| 'rate-limited'
		| 'invalid-request'
		| 'provider-error'
		| 'unavailable'
		| 'blocked';
	message: string;
	retryable: boolean;
	retryAfterSeconds?: number;
};

export type IntegrationResult<T> =
	{ ok: true; value: T } | { ok: false; error: IntegrationFailure };
