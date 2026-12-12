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
		// "Sealed" here is plaintext JSON under a made-up algorithm: enough to prove the round trip in
		// tests, and refused by the real vault.
		async seal(credentialRef) {
			const credentials = store.get(credentialRef);
			if (!credentials) throw new Error(`No credentials stored for ref: ${credentialRef}`);
			return {
				ciphertext: JSON.stringify(credentials),
				nonce: '',
				algorithm: 'in-memory',
				keyVersion: 0
			};
		},
		async open(sealed) {
			if (sealed.algorithm !== 'in-memory') throw new Error('Not sealed by this vault.');
			return JSON.parse(sealed.ciphertext) as Record<string, string>;
		},
		async delete(credentialRef) {
			store.delete(credentialRef);
		}
	};
}
