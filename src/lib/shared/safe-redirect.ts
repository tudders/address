// Deciding where a user may be sent after signing in.
//
// The destination arrives in a query parameter, which means an attacker controls it. A link to this
// app's own login page, carrying someone else's host in `?redirect=`, would send a freshly
// authenticated user somewhere hostile with the app's name in the address bar they just trusted.
// So the parameter is not sanitised into safety — it is either recognisably an internal path or it
// is discarded.

/** Where a caller lands when the requested destination cannot be trusted. */
export const DEFAULT_REDIRECT = '/app';

/**
 * A newline or other control character can break out of the value once it is written into a
 * Location header, turning a redirect into header injection.
 *
 * Checked by code point rather than a regular expression so this file contains no literal control
 * characters of its own — they survive copy-paste badly and read as invisible corruption in a diff.
 */
function hasControlCharacter(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}

/**
 * The requested path if it is unambiguously internal, otherwise `DEFAULT_REDIRECT`.
 *
 * Rejects anything that could resolve to another origin. `//evil.com` is the one worth naming: it
 * starts with a slash and looks internal, but browsers read it as a protocol-relative URL and go to
 * `evil.com`. Backslashes are rejected for the same reason — some browsers normalise `\` to `/`, so
 * `/\evil.com` is protocol-relative too.
 */
export function safeRedirect(target: string | null | undefined): string {
	if (typeof target !== 'string' || target.length === 0) return DEFAULT_REDIRECT;

	// Must be an absolute path on this origin: exactly one leading slash, no scheme, no authority.
	if (!target.startsWith('/')) return DEFAULT_REDIRECT;
	if (target.startsWith('//') || target.startsWith('/\\')) return DEFAULT_REDIRECT;
	if (hasControlCharacter(target)) return DEFAULT_REDIRECT;

	return target;
}
