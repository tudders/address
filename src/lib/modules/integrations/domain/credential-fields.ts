import type { IntegrationAuth } from './integration-manifest';

// What a provider's declared auth mode requires from whoever is connecting an account. This is the
// only place that reads `manifest.auth` to decide which fields a connect form must supply, so a new
// auth mode is handled here rather than in every route and use case.

/**
 * Credential modes the connection lifecycle can complete from a form, with no authorization
 * redirect. API keys qualify, and so does the OAuth client-credentials flow: it is a direct
 * machine-to-machine token exchange, and the client id and secret are credentials the tenant holds.
 * Only `authorization-code` genuinely needs a redirect and a state-bound callback.
 */
export function isDirectCredentialAuth(auth: IntegrationAuth): boolean {
	if (auth.type === 'api-key') return true;
	return auth.type === 'oauth2' && auth.flow === 'client-credentials';
}

export function requiredCredentialFields(auth: IntegrationAuth): readonly string[] {
	if (auth.type === 'api-key') return auth.fields;
	if (auth.type === 'oauth2' && auth.flow === 'client-credentials') return auth.fields ?? [];
	return [];
}

export function missingCredentialFields(
	auth: IntegrationAuth,
	submitted: Readonly<Record<string, string>>
): readonly string[] {
	return requiredCredentialFields(auth).filter((field) => !submitted[field]?.trim());
}

/**
 * Narrows a submission to exactly the fields the manifest declares, trimmed. Unknown fields are
 * dropped rather than stored: whatever else the caller sent is not this provider's credential, and
 * storing it would put unclassified material in the vault.
 */
export function pickCredentials(
	auth: IntegrationAuth,
	submitted: Readonly<Record<string, string>>
): Readonly<Record<string, string>> {
	const credentials: Record<string, string> = {};
	for (const field of requiredCredentialFields(auth)) {
		const value = submitted[field]?.trim();
		if (value) credentials[field] = value;
	}
	return credentials;
}
