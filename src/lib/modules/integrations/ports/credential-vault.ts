// Stores and resolves the secret material a provider needs for one call, keyed by a connection's
// opaque `credentialRef`. The runtime resolves credentials inside the executor, holds them in memory
// only for the call, and never puts them in URLs, logs, traces, queue messages, or domain objects.
// A production adapter stores ciphertext and decrypts with a Worker secret; the in-memory adapter is
// for tests and local development only.

/**
 * Secret material as the vault keeps it at rest: still encrypted. Safe to copy to another store
 * (an agent's ledger keeps one so a model call reads no database); only `open` with the vault's key
 * turns it back into credentials.
 */
export interface SealedCredential {
	readonly ciphertext: string;
	readonly nonce: string;
	readonly algorithm: string;
	readonly keyVersion: number;
}

export interface CredentialVault {
	/** Writes secret material under a fresh ref. Refs are never reused, so this never overwrites. */
	store(credentialRef: string, credentials: Readonly<Record<string, string>>): Promise<void>;
	resolve(credentialRef: string): Promise<Readonly<Record<string, string>>>;
	/** The material for a ref, still encrypted. Throws for an unknown ref. */
	seal(credentialRef: string): Promise<SealedCredential>;
	/** Decrypts sealed material. Throws if it was sealed under another key or has been tampered with. */
	open(sealed: SealedCredential): Promise<Readonly<Record<string, string>>>;
	/** Removes material for a ref. Deleting an unknown ref succeeds: revoke must be idempotent. */
	delete(credentialRef: string): Promise<void>;
}
