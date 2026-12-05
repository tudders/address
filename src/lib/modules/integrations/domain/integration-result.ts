export type IntegrationFailure = {
	code: 'authentication' | 'rate-limited' | 'invalid-request' | 'provider-error' | 'unavailable';
	message: string;
	retryable: boolean;
	retryAfterSeconds?: number;
};

export type IntegrationResult<T> =
	{ ok: true; value: T } | { ok: false; error: IntegrationFailure };
