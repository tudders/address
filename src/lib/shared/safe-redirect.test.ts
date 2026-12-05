// An open redirect on a login page is worth more to an attacker than on any other route: the victim
// has just been asked to trust this origin, and arrives at the destination already authenticated.
// These cases are the ones that look internal and are not.

import { describe, expect, it } from 'vitest';
import { DEFAULT_REDIRECT, safeRedirect } from './safe-redirect';

/** Built rather than typed, so no literal control character ends up in this file. */
const ctrl = (code: number) => String.fromCharCode(code);

describe('safeRedirect', () => {
	it('keeps an ordinary internal path', () => {
		expect(safeRedirect('/invitations/abc123')).toBe('/invitations/abc123');
		expect(safeRedirect('/app/settings/organisation')).toBe('/app/settings/organisation');
		expect(safeRedirect('/app?tab=members')).toBe('/app?tab=members');
	});

	it('falls back when nothing was requested', () => {
		expect(safeRedirect(null)).toBe(DEFAULT_REDIRECT);
		expect(safeRedirect(undefined)).toBe(DEFAULT_REDIRECT);
		expect(safeRedirect('')).toBe(DEFAULT_REDIRECT);
	});

	it('refuses an absolute URL to another origin', () => {
		expect(safeRedirect('https://evil.example/steal')).toBe(DEFAULT_REDIRECT);
		expect(safeRedirect('http://evil.example')).toBe(DEFAULT_REDIRECT);
	});

	it('refuses a protocol-relative URL, which reads as internal but is not', () => {
		// `//evil.example` starts with a slash and passes a naive "must start with /" check, but a
		// browser resolves it against the current scheme and leaves the origin entirely.
		expect(safeRedirect('//evil.example')).toBe(DEFAULT_REDIRECT);
		expect(safeRedirect('//evil.example/path')).toBe(DEFAULT_REDIRECT);
	});

	it('refuses the backslash spelling of the same trick', () => {
		// Some browsers normalise a backslash to a forward slash, making this protocol-relative too.
		expect(safeRedirect('/\\evil.example')).toBe(DEFAULT_REDIRECT);
	});

	it('refuses a scheme that is not http at all', () => {
		expect(safeRedirect('javascript:alert(1)')).toBe(DEFAULT_REDIRECT);
		expect(safeRedirect('data:text/html,<script>')).toBe(DEFAULT_REDIRECT);
	});

	it('refuses a relative path, which is ambiguous rather than safe', () => {
		expect(safeRedirect('app')).toBe(DEFAULT_REDIRECT);
		expect(safeRedirect('../admin')).toBe(DEFAULT_REDIRECT);
	});

	it('refuses control characters that could inject a header', () => {
		const crlf = `${ctrl(13)}${ctrl(10)}`;
		expect(safeRedirect(`/app${crlf}Set-Cookie: session=stolen`)).toBe(DEFAULT_REDIRECT);
		expect(safeRedirect(`/app${ctrl(10)}Location: https://evil.example`)).toBe(DEFAULT_REDIRECT);
		expect(safeRedirect(`/app${ctrl(0)}`)).toBe(DEFAULT_REDIRECT);
		expect(safeRedirect(`/app${ctrl(127)}`)).toBe(DEFAULT_REDIRECT);
	});

	it('leaves an ordinary space alone — it cannot terminate a header', () => {
		// Documented rather than incidental: the guard rejects control characters, not whitespace.
		expect(safeRedirect('/app x')).toBe('/app x');
	});
});
