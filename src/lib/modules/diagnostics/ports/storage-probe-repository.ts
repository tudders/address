import type { StorageProbe } from '../domain/storage-probe';

export interface StorageProbeRepository {
	create(probe: StorageProbe): Promise<unknown>;
	findById(ownerId: string, id: string): Promise<StorageProbe | null>;
	listByOwner(ownerId: string): Promise<readonly StorageProbe[]>;
	delete(ownerId: string, id: string): Promise<void>;
}
