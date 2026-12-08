// The origins Better Auth accepts on state-changing requests and redirect targets.
//
// The native Expo app has no web origin: the `@better-auth/expo` plugin turns its `expo-origin`
// header into the request's origin, and that is the app's URL scheme. Non-http origins match by
// prefix, so `address://` covers every deep link into the app. It is always trusted, whatever
// TRUSTED_ORIGINS says, because the app is part of the product, not deployment configuration.
// Expo Go (`exp://`) is how the app runs in development, so it is trusted everywhere except
// production.

export const NATIVE_APP_SCHEME = 'address://';
const EXPO_GO_SCHEME = 'exp://';

export function trustedOriginsFor(env: Env, origin: string, baseURL: string): string[] {
	const configured = (env.TRUSTED_ORIGINS || `${origin},${baseURL}`)
		.split(',')
		.map((value) => value.trim())
		.filter(Boolean);
	const native =
		env.APP_ENV === 'production' ? [NATIVE_APP_SCHEME] : [NATIVE_APP_SCHEME, EXPO_GO_SCHEME];

	return [...new Set([...configured, ...native])];
}
