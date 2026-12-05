import { and, desc, eq } from 'drizzle-orm';

import { getDb } from '$lib/platform/database/client';
import { storageProbe } from './schema';
import type { StorageProbeRepository } from '../../ports/storage-probe-repository';

export function createStorageProbeRepository(d1: D1Database): StorageProbeRepository {
	const db = getDb(d1, { storageProbe });
	const columns = {
		id: storageProbe.id,
		ownerId: storageProbe.ownerId,
		label: storageProbe.label,
		objectKey: storageProbe.objectKey,
		kvKey: storageProbe.kvKey,
		createdAt: storageProbe.createdAt
	};

	return {
		async create(probe) {
			await db.insert(storageProbe).values(probe);
		},
		async findById(ownerId, id) {
			return (
				(await db
					.select(columns)
					.from(storageProbe)
					.where(and(eq(storageProbe.ownerId, ownerId), eq(storageProbe.id, id)))
					.get()) ?? null
			);
		},
		async listByOwner(ownerId) {
			return db
				.select(columns)
				.from(storageProbe)
				.where(eq(storageProbe.ownerId, ownerId))
				.orderBy(desc(storageProbe.createdAt), desc(storageProbe.id))
				.limit(50)
				.all();
		},
		async delete(ownerId, id) {
			await db
				.delete(storageProbe)
				.where(and(eq(storageProbe.ownerId, ownerId), eq(storageProbe.id, id)));
		}
	};
}
