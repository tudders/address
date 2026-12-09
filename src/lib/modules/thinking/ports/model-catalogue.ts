import type { ModelId, ModelProfile } from '../domain/model';
import type { RoutingPolicy } from '../domain/routing';

// "Something must know which models exist, what they cost, and which to recommend." Prices change
// and models are released; the catalogue is where that knowledge is kept current.

export interface ModelCatalogue {
	/** When the prices were last checked against the host, as `YYYY-MM-DD`. */
	readonly pricedOn: string;
	list(): readonly ModelProfile[];
	find(id: ModelId): ModelProfile | undefined;
	/** The recommended models for each task, in order. Routes `reply` at least. */
	recommended(): RoutingPolicy;
}
