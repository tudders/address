// Stores and resolves the secret material a provider needs for one call, keyed by a connection's
// opaque `credentialRef`. The runtime resolves credentials inside the executor, holds them in memory
// only for the call, and never puts them in URLs, logs, traces, queue messages, or domain objects.
// A production adapter stores ciphertext and decrypts with a Worker secret; the in-memory adapter is
// for tests and local development only.

export interface CredentialVault {
	/** Writes secret material under a fresh ref. Refs are never reused, so this never overwrites. */
	store(credentialRef: string, credentials: Readonly<Record<string, string>>): Promise<void>;
	resolve(credentialRef: string): Promise<Readonly<Record<string, string>>>;
	/** Removes material for a ref. Deleting an unknown ref succeeds: revoke must be idempotent. */
	delete(credentialRef: string): Promise<void>;
}
