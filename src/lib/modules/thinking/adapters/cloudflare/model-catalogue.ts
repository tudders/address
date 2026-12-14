import { isSelectable, type ModelProfile } from '../../domain/model';
import type { ModelCatalogue, ModelList } from '../../ports/model-catalogue';
import type { ModelConnections } from '../connection/connections';
import { modelsFromListing } from '../connection/model-list';

// Each key's model list, kept in KV (`MODELS_KV`, models stage 1 decision 1) under
// `models:v1:<connectionId>`. A thought reads it once, at the edge, and reads no D1. A copy is fresh
// for six hours; after that, or when the owner asks, the provider is read again through the
// connection's `models.list`. KV keeps a copy seven days, so when the provider cannot be read the
// last list is used, marked stale, and the agent keeps thinking. Only models an owner can pick are
// kept. Every agent on a key shares its list, because the list belongs to the connection.

export const modelCatalogueRules = {
	/** A copy younger than this is used without asking the provider. */
	freshMs: 6 * 3_600_000,
	/** How long KV keeps a copy to fall back on (`expirationTtl`, seconds). */
	keptSeconds: 7 * 24 * 3_600
} as const;

/** The part of a KV namespace this needs, so a test can stand in for it. */
export interface ModelListStore {
	get(key: string): Promise<string | null>;
	put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
	delete(key: string): Promise<void>;
}

interface Kept {
	readonly provider: string;
	readonly listedAt: string;
	readonly models: readonly ModelProfile[];
}

const keyOf = (connectionId: string) => `models:v1:${connectionId}`;

function parse(raw: string | null): Kept | null {
	if (!raw) return null;
	try {
		const kept = JSON.parse(raw) as Partial<Kept>;
		if (
			typeof kept.provider === 'string' &&
			typeof kept.listedAt === 'string' &&
			Number.isFinite(Date.parse(kept.listedAt)) &&
			Array.isArray(kept.models)
		) {
			return kept as Kept;
		}
	} catch {
		// Unreadable: as if nothing were kept.
	}
	return null;
}

const listOf = (kept: Kept, stale: boolean): ModelList => ({
	provider: kept.provider,
	listedAt: new Date(kept.listedAt),
	stale,
	models: kept.models
});

export function createKvModelCatalogue(options: {
	readonly store: ModelListStore;
	readonly connections: Pick<ModelConnections, 'listModels'>;
	readonly now?: () => Date;
}): ModelCatalogue {
	const { store, connections } = options;
	const now = options.now ?? (() => new Date());

	async function read(connectionId: string): Promise<Kept | null> {
		try {
			return parse(await store.get(keyOf(connectionId)));
		} catch (cause) {
			console.error('thinking: could not read a kept model list', cause);
			return null;
		}
	}

	return {
		async models(request) {
			const kept = await read(request.connectionId);
			const at = now();
			const fresh =
				kept !== null && at.getTime() - Date.parse(kept.listedAt) < modelCatalogueRules.freshMs;
			if (kept && fresh && !request.refresh) return listOf(kept, false);

			const fallback = kept ? listOf(kept, true) : null;
			try {
				const sealed = typeof request.sealed === 'string' ? request.sealed : await request.sealed();
				if (!sealed) return fallback;
				const answer = await connections.listModels({
					organizationId: request.organizationId,
					sealed,
					...(request.signal ? { signal: request.signal } : {})
				});
				if (!answer.ok) return fallback;
				const models = modelsFromListing(answer.value, answer.provider);
				if (!models) return fallback;

				const listed: Kept = {
					provider: answer.provider,
					listedAt: at.toISOString(),
					models: models.filter(isSelectable)
				};
				try {
					await store.put(keyOf(request.connectionId), JSON.stringify(listed), {
						expirationTtl: modelCatalogueRules.keptSeconds
					});
				} catch (cause) {
					console.error('thinking: could not keep a model list', cause);
				}
				return listOf(listed, false);
			} catch (cause) {
				console.error("thinking: could not read a provider's model list", cause);
				return fallback;
			}
		},
		async forget(connectionId) {
			await store.delete(keyOf(connectionId));
		}
	};
}
