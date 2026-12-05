import type { StorageProbe } from '../domain/storage-probe';
import type { StoredKeySummary } from '../ports/key-value-store';
import type { StoredObjectSummary } from '../ports/object-store';
import type { DiagnosticsDependencies } from './dependencies';

export interface StorageInventory {
	readonly d1: readonly StorageProbe[];
	readonly r2: readonly StoredObjectSummary[];
	readonly kv: readonly StoredKeySummary[];
}

export async function listStorageInventory(
	deps: DiagnosticsDependencies,
	ownerId: string
): Promise<StorageInventory> {
	const [d1, r2, kv] = await Promise.all([
		deps.repository.listByOwner(ownerId),
		deps.objectStore.list(`diagnostics/${ownerId}/`),
		deps.keyValueStore.list(`diagnostics:${ownerId}:`)
	]);

	return { d1, r2, kv };
}
