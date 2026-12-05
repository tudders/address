import type { DiagnosticsDependencies } from './dependencies';

export async function deleteStorageProbe(
	deps: DiagnosticsDependencies,
	ownerId: string,
	id: string
): Promise<boolean> {
	const probe = await deps.repository.findById(ownerId, id);
	if (!probe) return false;

	await Promise.all([
		deps.objectStore.delete(probe.objectKey),
		deps.keyValueStore.delete(probe.kvKey)
	]);
	await deps.repository.delete(ownerId, id);
	return true;
}
