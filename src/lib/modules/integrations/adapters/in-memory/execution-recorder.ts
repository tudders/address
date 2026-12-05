import type { ExecutionRecord, ExecutionRecorder } from '../../ports/execution-recorder';

// Reference execution recorder for tests and local development. A production adapter appends to D1
// instead of an array; the port is the same either way.
export type InMemoryExecutionRecorder = ExecutionRecorder & {
	readonly entries: readonly ExecutionRecord[];
};

export function createInMemoryExecutionRecorder(): InMemoryExecutionRecorder {
	const entries: ExecutionRecord[] = [];
	return {
		entries,
		async record(entry) {
			entries.push(entry);
		}
	};
}
