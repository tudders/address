import { validateStorageProbeInput, type StorageProbe } from '../domain/storage-probe';
import type { DiagnosticsDependencies } from './dependencies';

export interface CreateStorageProbeInput {
	readonly ownerId: string;
	readonly label: string;
	readonly payload: string;
}

interface CreateStorageProbeRuntime {
	readonly id: () => string;
	readonly now: () => Date;
}

const runtime: CreateStorageProbeRuntime = {
	id: () => crypto.randomUUID(),
	now: () => new Date()
};

export async function createStorageProbe(
	deps: DiagnosticsDependencies,
	input: CreateStorageProbeInput,
	clock: CreateStorageProbeRuntime = runtime
): Promise<StorageProbe> {
	validateStorageProbeInput(input.label, input.payload);

	const id = clock.id();
	const probe: StorageProbe = {
		id,
		ownerId: input.ownerId,
		label: input.label.trim(),
		objectKey: `diagnostics/${input.ownerId}/${id}.txt`,
		kvKey: `diagnostics:${input.ownerId}:${id}`,
		createdAt: clock.now()
	};

	await deps.objectStore.put(probe.objectKey, input.payload);
	try {
		await deps.keyValueStore.put(
			probe.kvKey,
			JSON.stringify({
				id: probe.id,
				label: probe.label,
				createdAt: probe.createdAt.toISOString(),
				status: 'ready'
			})
		);
	} catch (cause) {
		await deps.objectStore.delete(probe.objectKey);
		throw cause;
	}

	try {
		await deps.repository.create(probe);
	} catch (cause) {
		await Promise.allSettled([
			deps.objectStore.delete(probe.objectKey),
			deps.keyValueStore.delete(probe.kvKey)
		]);
		throw cause;
	}

	return probe;
}
