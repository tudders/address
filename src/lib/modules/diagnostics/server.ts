import { createStorageProbe } from './application/create-storage-probe';
import { deleteStorageProbe } from './application/delete-storage-probe';
import { inspectStorageProbe } from './application/inspect-storage-probe';
import { listDatabaseTables } from './application/list-database-tables';
import { listStorageInventory } from './application/list-storage-inventory';
import { createDatabaseInspector } from './adapters/d1/database-inspector';
import { createStorageProbeRepository } from './adapters/d1/storage-probe-repository';
import { createR2ObjectStore } from './adapters/r2/object-store';
import { createCloudflareKeyValueStore } from './adapters/kv/key-value-store';
import type { CreateStorageProbeInput } from './application/create-storage-probe';

export type { DatabaseTable, DatabaseColumn } from './domain/database-table';

export function createDiagnostics(env: Env) {
	const deps = {
		repository: createStorageProbeRepository(env.DB),
		objectStore: createR2ObjectStore(env.FILES),
		keyValueStore: createCloudflareKeyValueStore(env.DIAGNOSTICS_KV),
		database: createDatabaseInspector(env.DB)
	};

	return {
		createProbe: (input: CreateStorageProbeInput) => createStorageProbe(deps, input),
		listInventory: (ownerId: string) => listStorageInventory(deps, ownerId),
		inspectProbe: (ownerId: string, id: string) => inspectStorageProbe(deps, ownerId, id),
		deleteProbe: (ownerId: string, id: string) => deleteStorageProbe(deps, ownerId, id),
		/** Every table and view in this environment's D1 database, with row and column counts. */
		listTables: () => listDatabaseTables(deps)
	};
}
