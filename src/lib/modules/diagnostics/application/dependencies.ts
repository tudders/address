import type { DatabaseInspector } from '../ports/database-inspector';
import type { ObjectStore } from '../ports/object-store';
import type { KeyValueStore } from '../ports/key-value-store';
import type { StorageProbeRepository } from '../ports/storage-probe-repository';

export interface DiagnosticsDependencies {
	readonly repository: StorageProbeRepository;
	readonly objectStore: ObjectStore;
	readonly keyValueStore: KeyValueStore;
	readonly database: DatabaseInspector;
}
