// The `state` parameter is the only thing tying a callback to the tenant who started it. Everything
// the callback needs to trust is stored here at authorize time and read back exactly once:
//
//   - `organizationId` and `userId`  -- so a callback cannot create a connection for someone else
//   - `providerId`             -- so a code from one vendor cannot be exchanged at another
//   - `codeVerifier`           -- the PKCE secret, which must never travel through the browser
//   - `redirectPath`           -- where to send the tenant afterwards, always app-relative
//   - `expiresAt`              -- an unfinished authorization stops being usable
//
// `consume` is single-use by contract: the read and the delete happen together, so a replayed
// callback finds nothing. That is what makes a leaked state value worthless.

export type OAuthAuthorizationState = {
	state: string;
	organizationId: string;
	userId: string;
	providerId: string;
	codeVerifier: string | null;
	/** App-relative path, never an absolute URL: an open redirect starts as a stored destination. */
	redirectPath: string;
	/** Existing connection being reconnected, or null when this is a new connection. */
	connectionId: string | null;
	createdAt: string;
	expiresAt: string;
};

export interface OAuthStateStore {
	create(state: OAuthAuthorizationState): Promise<void>;
	/** Returns the state and removes it. Returns null if unknown, already used, or expired. */
	consume(state: string): Promise<OAuthAuthorizationState | null>;
}
