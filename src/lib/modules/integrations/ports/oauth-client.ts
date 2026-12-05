import type { IntegrationResult } from '../domain/integration-result';

// The authorization-code half of a provider. A provider implements this when its manifest declares
// the `authorization-code` flow; the connection lifecycle drives it and owns everything durable --
// state, storage, encryption. The client here only talks to the vendor.
//
// The app's own client id and secret never appear in these types: they are read from Worker secrets
// inside the adapter that builds this client, so no use case, route, or log ever holds them.

export type AuthorizationRequest = {
	/** Where the vendor sends the tenant back. Must match the app's registered redirect URI. */
	redirectUri: string;
	/** Opaque, single-use, bound to tenant and user by the state store. */
	state: string;
	/** PKCE verifier the caller generated and stored, when the provider uses PKCE. */
	codeVerifier?: string;
};

/** Tokens as the vendor returned them, before they are stored. */
export type OAuthTokens = {
	accessToken: string;
	refreshToken: string | null;
	/** Absolute ISO expiry, computed from the vendor's `expires_in`. Null when it never expires. */
	expiresAt: string | null;
	scopes: readonly string[];
	/** The vendor's id for the connected account, when the token response identifies one. */
	externalAccountId: string | null;
};

export interface OAuthClient {
	/** Whether this provider expects a PKCE verifier, so the caller knows to generate one. */
	readonly usesPkce: boolean;
	/** The vendor URL to send the tenant to. Async because the PKCE challenge is a SHA-256 digest. */
	buildAuthorizationUrl(request: AuthorizationRequest): Promise<string>;
	/** Exchanges the code the callback received. Never called with a code that failed state checks. */
	exchangeCode(
		code: string,
		request: AuthorizationRequest,
		signal?: AbortSignal
	): Promise<IntegrationResult<OAuthTokens>>;
	/** Mints a new access token from a refresh token. */
	refresh(refreshToken: string, signal?: AbortSignal): Promise<IntegrationResult<OAuthTokens>>;
}
