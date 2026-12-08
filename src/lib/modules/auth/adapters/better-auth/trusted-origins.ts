// The origins Better Auth accepts on state-changing requests and redirect targets.
//
// The native Expo app has no web origin: the `@better-auth/expo` plugin turns its `expo-origin`
// header into the request's origin, and that is the app's URL scheme. It is always trusted, whatever
// TRUSTED_ORIGINS says, because the app is part of the product, not deployment configuration.
//
// Better Auth matches non-http origins by PREFIX, so a trusted scheme trusts every URL under it.
// That is right for `address://` (only our app should handle it) and wrong for Expo Go's `exp://`,
// which points at whatever host the URL names: trusting it would let an OAuth callback deliver a
// session to an attacker's dev server. Expo Go is therefore never trusted by default. A developer
// adds their exact dev address (e.g. `exp://192.168.1.20:8081`) to TRUSTED_ORIGINS in local config.

export const NATIVE_APP_SCHEME = 'address://';

export function trustedOriginsFor(env: Env, origin: string, baseURL: string): string[] {
	const configured = (env.TRUSTED_ORIGINS || `${origin},${baseURL}`)
		.split(',')
		.map((value) => value.trim())
		.filter(Boolean);

	return [...new Set([...configured, NATIVE_APP_SCHEME])];
}
