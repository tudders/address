interface AuthRequestError {
	readonly status?: number;
}

const unavailableMessage =
	'Email sign-in is temporarily unavailable. No code was sent. Please try again later.';

export function otpRequestErrorMessage(error?: AuthRequestError | null): string {
	if (error?.status === 429) {
		return 'Too many codes have been requested. Please wait a few minutes before trying again.';
	}

	if (error?.status === 403) {
		return 'The security check failed or expired. Please complete it again.';
	}

	return unavailableMessage;
}

export function otpVerificationErrorMessage(error?: AuthRequestError | null): string {
	if (error?.status === 400 || error?.status === 401) {
		return 'That code is invalid or has expired.';
	}

	return 'We could not verify the code because sign-in is temporarily unavailable. Please try again.';
}
