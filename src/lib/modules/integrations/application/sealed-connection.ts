import { executeOperation, type ExecuteOperationInput } from './execute-operation';
import type { IntegrationDependencies } from './dependencies';
import type { IntegrationConnection } from '../ports/connection-repository';
import type { CredentialVault, SealedCredential } from '../ports/credential-vault';
import type { IntegrationResult } from '../domain/integration-result';

// A connection sealed for another store to keep: the connection as it was, and its credential still
// encrypted. An agent's ledger holds one for the key the agent thinks on, so a model call runs
// without reading the connection or the vault from the database (agents stage 5).
//
// Only a connection that needs no refresh can be sealed: a refresh rewrites the credential, and a
// copy elsewhere would go stale without anyone telling it. API-key connections never refresh.

interface Sealed {
	readonly v: 1;
	readonly connection: IntegrationConnection;
	readonly credential: SealedCredential;
}

export interface SealConnectionInput {
	readonly organizationId: string;
	readonly connectionId: string;
}

/** The connection sealed, or null when it is not this tenant's, not active, or refreshes. */
export async function sealConnection(
	deps: Pick<IntegrationDependencies, 'connections' | 'credentials'>,
	input: SealConnectionInput
): Promise<{ readonly sealed: string; readonly connection: IntegrationConnection } | null> {
	const connection = await deps.connections.findById(input.organizationId, input.connectionId);
	if (!connection || connection.status !== 'active' || connection.refreshAfter) return null;
	const credential = await deps.credentials.seal(connection.credentialRef);
	const sealed: Sealed = { v: 1, connection, credential };
	return { sealed: JSON.stringify(sealed), connection };
}

export interface SealedDependencies {
	/** Opens sealed material: the vault's `open`, reached lazily so a missing key is a failed call. */
	readonly open: CredentialVault['open'];
	readonly loadProvider: IntegrationDependencies['loadProvider'];
}

const unknownConnection: IntegrationResult<never> = {
	ok: false,
	error: {
		code: 'invalid-request',
		message: 'Unknown connection for this tenant.',
		retryable: false
	}
};

function refused(): never {
	throw new Error('A sealed connection is read-only.');
}

/**
 * Runs one operation on a sealed connection, through the same executor as every other call: the
 * same input and output validation, the same failure mapping, the same "nothing throws". Nothing is
 * read from the database. A seal for another tenant is an unknown connection. `onPartial` travels
 * with the request, so a streaming operation streams here exactly as it does anywhere else.
 */
export async function executeSealed(
	deps: SealedDependencies,
	sealed: string,
	request: Omit<ExecuteOperationInput, 'connectionId'>
): Promise<IntegrationResult<unknown>> {
	let parsed: Sealed;
	try {
		parsed = JSON.parse(sealed) as Sealed;
	} catch {
		return unknownConnection;
	}
	const snapshot = parsed?.connection;
	if (parsed?.v !== 1 || !snapshot || snapshot.organizationId !== request.organizationId) {
		return unknownConnection;
	}

	return executeOperation(
		{
			connections: {
				findById: async (organizationId, connectionId) =>
					organizationId === snapshot.organizationId && connectionId === snapshot.id
						? snapshot
						: null,
				listByOrganisation: async () => [snapshot],
				save: refused,
				updateStatus: refused
			},
			credentials: {
				resolve: async () => deps.open(parsed.credential),
				open: (material) => deps.open(material),
				seal: refused,
				store: refused,
				delete: refused
			},
			loadProvider: deps.loadProvider
		},
		{ ...request, connectionId: snapshot.id }
	);
}

/**
 * The provider id inside a sealed connection, read without opening the credential: which provider a
 * call on this seal will reach (models stage 1: whose model list it is). Null when it is not a seal.
 */
export function providerOfSealed(sealed: string): string | null {
	try {
		const parsed = JSON.parse(sealed) as Partial<Sealed> | null;
		const providerId = parsed?.v === 1 ? parsed.connection?.providerId : undefined;
		return typeof providerId === 'string' && providerId ? providerId : null;
	} catch {
		return null;
	}
}
