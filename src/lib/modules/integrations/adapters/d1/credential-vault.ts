import { eq } from 'drizzle-orm';

import { getDb } from '$lib/platform/database/client';
import * as schema from './schema';
import type { CredentialVault, SealedCredential } from '../../ports/credential-vault';

// Tenant credentials at rest: AES-256-GCM ciphertext in D1, decrypted with a Worker secret that
// never leaves this adapter. Nothing else in the app can read this table into plaintext, and the
// plaintext exists only for the duration of one call inside the executor.
//
// The key is a Worker secret rather than a KV value or a derived string: it is the one thing that
// makes the stored rows useless to anyone who obtains a copy of the database.

const ALGORITHM = 'AES-GCM';
const NONCE_BYTES = 12;

export type CredentialVaultConfig = {
	/** Base64-encoded 32-byte key, from the `INTEGRATION_CREDENTIAL_KEY` Worker secret. */
	key: string;
	/**
	 * Increment when introducing a new key. Rows carry the version they were written with, so old
	 * rows stay readable while new writes use the new key.
	 */
	keyVersion?: number;
};

export function createCredentialVault(
	d1: D1Database,
	config: CredentialVaultConfig
): CredentialVault {
	const db = getDb(d1, schema);
	const keyVersion = config.keyVersion ?? 1;
	let keyPromise: Promise<CryptoKey> | undefined;

	// Imported once per instance and reused: importKey is not free, and every execution resolves a
	// credential.
	function cryptoKey(): Promise<CryptoKey> {
		return (keyPromise ??= importKey(config.key));
	}

	async function seal(credentialRef: string): Promise<SealedCredential> {
		const row = await db
			.select()
			.from(schema.integrationCredential)
			.where(eq(schema.integrationCredential.credentialRef, credentialRef))
			.get();
		// Callers turn any throw from here into a fixed authentication failure, so nothing about the
		// stored material or the key reaches a caller.
		if (!row) throw new Error('No credentials stored for that ref.');
		return {
			ciphertext: row.ciphertext,
			nonce: row.nonce,
			algorithm: row.algorithm,
			keyVersion: row.keyVersion
		};
	}

	async function open(sealed: SealedCredential): Promise<Readonly<Record<string, string>>> {
		if (sealed.algorithm !== ALGORITHM) throw new Error('Unsupported credential algorithm.');
		if (sealed.keyVersion !== keyVersion) {
			throw new Error('Credential was written with a different key version.');
		}
		const plaintext = await crypto.subtle.decrypt(
			{ name: ALGORITHM, iv: fromBase64(sealed.nonce) },
			await cryptoKey(),
			fromBase64(sealed.ciphertext)
		);
		const parsed: unknown = JSON.parse(new TextDecoder().decode(plaintext));
		if (!isCredentialRecord(parsed)) throw new Error('Stored credential has an unexpected shape.');
		return parsed;
	}

	return {
		async store(credentialRef, credentials) {
			const nonce = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(NONCE_BYTES)));
			const ciphertext = await crypto.subtle.encrypt(
				{ name: ALGORITHM, iv: nonce },
				await cryptoKey(),
				new TextEncoder().encode(JSON.stringify(credentials))
			);

			await db.insert(schema.integrationCredential).values({
				credentialRef,
				ciphertext: toBase64(new Uint8Array(ciphertext)),
				nonce: toBase64(nonce),
				algorithm: ALGORITHM,
				keyVersion,
				createdAt: new Date().toISOString()
			});
		},

		async resolve(credentialRef) {
			return open(await seal(credentialRef));
		},

		seal,
		open,

		async delete(credentialRef) {
			await db
				.delete(schema.integrationCredential)
				.where(eq(schema.integrationCredential.credentialRef, credentialRef));
		}
	};
}

async function importKey(key: string): Promise<CryptoKey> {
	const raw = fromBase64(key);
	if (raw.byteLength !== 32) {
		throw new Error('INTEGRATION_CREDENTIAL_KEY must be a base64-encoded 32-byte key.');
	}
	return crypto.subtle.importKey('raw', raw, ALGORITHM, false, ['encrypt', 'decrypt']);
}

function isCredentialRecord(value: unknown): value is Record<string, string> {
	return (
		typeof value === 'object' &&
		value !== null &&
		!Array.isArray(value) &&
		Object.values(value).every((entry) => typeof entry === 'string')
	);
}

function toBase64(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

// The explicit ArrayBuffer keeps the result typed as `Uint8Array<ArrayBuffer>`, which is what
// SubtleCrypto accepts: a plain `new Uint8Array(n)` widens to `ArrayBufferLike` and is rejected.
function fromBase64(value: string): Uint8Array<ArrayBuffer> {
	const binary = atob(value);
	const bytes = new Uint8Array(new ArrayBuffer(binary.length));
	for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
	return bytes;
}
