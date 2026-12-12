import type { ModelGateway } from '../../ports/model-gateway';
import { createFakeGateway } from './model-gateway';

/**
 * Outside production, an agent with no key still gets the whole thinking flow: routing,
 * reservations, the ledger, the usage view. Answers come from the fake gateway and are labelled as
 * rehearsals, and their tokens are priced from the catalogue. An agent with a key of its own gets the
 * real model. Production never wraps its gateway in this.
 */
export function withRehearsal(real: ModelGateway): ModelGateway {
	const fake = createFakeGateway({ host: real.host });
	return {
		host: real.host,
		complete: async (request) => (request.key ? real.complete(request) : fake.complete(request))
	};
}
