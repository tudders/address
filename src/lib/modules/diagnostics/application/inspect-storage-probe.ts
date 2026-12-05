import type { DiagnosticsDependencies } from './dependencies';

export async function inspectStorageProbe(
	deps: DiagnosticsDependencies,
	ownerId: string,
	id: string
) {
	const probe = await deps.repository.findById(ownerId, id);
	if (!probe) return null;

	const [r2Value, kvValue] = await Promise.all([
		deps.objectStore.get(probe.objectKey),
		deps.keyValueStore.get(probe.kvKey)
	]);
	return { probe, r2Value, kvValue };
}
