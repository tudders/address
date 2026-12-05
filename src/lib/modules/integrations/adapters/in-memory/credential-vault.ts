import type { CredentialVault } from '../../ports/credential-vault';

// Reference credential vault for tests and local development. It holds plaintext in memory and MUST
// NOT be used in production: the D1 adapter stores ciphertext and decrypts with a Worker secret,
// keyed by the same credential ref.
export type InMemoryCredentialVault = CredentialVault & {
	readonly refs: readonly string[];
};

export function createInMemoryCredentialVault(
	seed: Record<string, Record<string, string>> = {}
): InMemoryCredentialVault {
	const store = new Map<string, Readonly<Record<string, string>>>(Object.entries(seed));

	return {
		get refs() {
			return [...store.keys()];
		},
		async store(credentialRef, credentials) {
			store.set(credentialRef, { ...credentials });
		},
		async resolve(credentialRef) {
			const credentials = store.get(credentialRef);
			if (!credentials) throw new Error(`No credentials stored for ref: ${credentialRef}`);
			return credentials;
		},
		async delete(credentialRef) {
			store.delete(credentialRef);
		}
	};
}
