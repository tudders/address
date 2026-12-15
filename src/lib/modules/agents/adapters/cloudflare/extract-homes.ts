import { durableObject } from '$lib/platform/cloudflare/durable-objects';
import type { ExtractHomes } from '../../ports/extract-homes';

// The homes as the extraction consumer reaches them (recall R1): by the agent id it read off the
// `address-extract` Queue, internal only, like `createTurnHomes`. Every method is `async` and awaits
// the stub, so callers get a native Promise (see `agent-homes.ts`).

export function createExtractHomes(namespace: Env['AGENT_HOME']): ExtractHomes {
	// Every home today has no jurisdiction. Ids do not carry one yet; see stage 4's plan.
	const home = (agentId: string) => durableObject(namespace, agentId, null);
	return {
		extractionBatch: async (pointer) => await home(pointer.agentId).extractionBatch(pointer),
		recordExtraction: async (agentId, write) => await home(agentId).recordExtraction(write),
		extractionRefused: async (agentId, pointer, reason) =>
			await home(agentId).extractionRefused(pointer, reason)
	};
}
