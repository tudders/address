export const storageProbeLimits = {
	label: 80,
	payload: 10_000
} as const;

export interface StorageProbe {
	readonly id: string;
	readonly ownerId: string;
	readonly label: string;
	readonly objectKey: string;
	readonly kvKey: string;
	readonly createdAt: Date;
}

export function validateStorageProbeInput(label: string, payload: string): void {
	if (!label.trim()) throw new Error('Give the probe a label.');
	if (label.length > storageProbeLimits.label) {
		throw new Error(`Labels must be ${storageProbeLimits.label} characters or fewer.`);
	}
	if (!payload.trim()) throw new Error('Add a payload to store in R2.');
	if (payload.length > storageProbeLimits.payload) {
		throw new Error(`Payloads must be ${storageProbeLimits.payload} characters or fewer.`);
	}
}
