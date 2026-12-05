import { describe, expect, it } from 'vitest';
import { otpRequestErrorMessage, otpVerificationErrorMessage } from './login-errors';

describe('otpRequestErrorMessage', () => {
	it('explains that a provider failure did not send a code', () => {
		expect(otpRequestErrorMessage({ status: 500 })).toBe(
			'Email sign-in is temporarily unavailable. No code was sent. Please try again later.'
		);
	});

	it('gives rate-limited users an actionable retry message', () => {
		expect(otpRequestErrorMessage({ status: 429 })).toBe(
			'Too many codes have been requested. Please wait a few minutes before trying again.'
		);
	});

	it('explains a failed security check', () => {
		expect(otpRequestErrorMessage({ status: 403 })).toBe(
			'The security check failed or expired. Please complete it again.'
		);
	});

	it('handles network exceptions without exposing internals', () => {
		expect(otpRequestErrorMessage()).toBe(
			'Email sign-in is temporarily unavailable. No code was sent. Please try again later.'
		);
	});
});

describe('otpVerificationErrorMessage', () => {
	it('identifies a rejected code', () => {
		expect(otpVerificationErrorMessage({ status: 400 })).toBe(
			'That code is invalid or has expired.'
		);
	});

	it('does not mislabel a service failure as an invalid code', () => {
		expect(otpVerificationErrorMessage({ status: 500 })).toBe(
			'We could not verify the code because sign-in is temporarily unavailable. Please try again.'
		);
	});

	it('handles a network exception', () => {
		expect(otpVerificationErrorMessage()).toBe(
			'We could not verify the code because sign-in is temporarily unavailable. Please try again.'
		);
	});
});
