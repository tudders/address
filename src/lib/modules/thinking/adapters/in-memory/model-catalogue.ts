import { isSelectable, type ModelProfile } from '../../domain/model';
import type { ModelCatalogue, ModelListRequest } from '../../ports/model-catalogue';

// Model lists in memory, per connection, for tests and the evaluation script: every connection lists
// `models` unless a test sets its own (or null, for a provider whose list cannot be read). Like the
// KV catalogue, it hands out only models an owner can pick.

export interface InMemoryCatalogue extends ModelCatalogue {
	/** What one connection's provider lists from now on; null: its list cannot be read. */
	set(connectionId: string, models: readonly ModelProfile[] | null, stale?: boolean): void;
	/** Every request, in order: how a test counts reads. */
	readonly reads: readonly ModelListRequest[];
}

export function createInMemoryCatalogue(
	options: {
		/** What every connection lists unless set; null: no list can be read. */
		readonly models?: readonly ModelProfile[] | null;
		readonly now?: () => Date;
	} = {}
): InMemoryCatalogue {
	const fallback = options.models ?? null;
	const now = options.now ?? (() => new Date());
	const lists = new Map<string, { models: readonly ModelProfile[] | null; stale: boolean }>();
	const reads: ModelListRequest[] = [];

	return {
		reads,
		set(connectionId, models, stale = false) {
			lists.set(connectionId, { models, stale });
		},
		async models(request) {
			reads.push(request);
			const { models, stale } = lists.get(request.connectionId) ?? {
				models: fallback,
				stale: false
			};
			if (!models) return null;
			return {
				provider: models[0]?.provider ?? 'in-memory',
				listedAt: now(),
				stale,
				models: models.filter(isSelectable)
			};
		},
		async forget(connectionId) {
			lists.delete(connectionId);
		}
	};
}

/** A KV namespace's model-list part, in a Map: the KV catalogue's store for in-memory thinking. */
export function createMemoryListStore(): {
	get(key: string): Promise<string | null>;
	put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
	delete(key: string): Promise<void>;
} {
	const values = new Map<string, string>();
	return {
		get: async (key) => values.get(key) ?? null,
		put: async (key, value) => {
			values.set(key, value);
		},
		delete: async (key) => {
			values.delete(key);
		}
	};
}
