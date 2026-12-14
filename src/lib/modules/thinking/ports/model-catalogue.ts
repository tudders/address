import type { ModelProfile } from '../domain/model';

// "Something must know which models a key's provider offers, and what each can do and costs." The
// provider is the source of truth (models stage 1); this is a copy of its list, kept for a few hours
// and refreshed when stale or when the owner asks. It holds only models an owner can pick.

/** The models one connection's provider offers, as of `listedAt`. */
export interface ModelList {
	/** The provider the connection is to. */
	readonly provider: string;
	readonly listedAt: Date;
	/** The provider could not be read, so this is an older copy. */
	readonly stale: boolean;
	readonly models: readonly ModelProfile[];
}

export interface ModelListRequest {
	readonly organizationId: string;
	readonly connectionId: string;
	/**
	 * The sealed connection, or how to get it: asked for only when the provider has to be read, so a
	 * fresh copy costs nothing more.
	 */
	readonly sealed: string | (() => Promise<string | null>);
	/** Read the provider even if the copy is fresh: the owner asked. */
	readonly refresh?: boolean;
	readonly signal?: AbortSignal;
}

export interface ModelCatalogue {
	/** The connection's list. Null when the provider cannot be read and nothing is kept. Never throws. */
	models(request: ModelListRequest): Promise<ModelList | null>;
	/** Drops the copy of a revoked connection's list. */
	forget(connectionId: string): Promise<void>;
}
