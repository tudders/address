import type { ModelGateway } from '../../ports/model-gateway';
import { createFakeGateway, rehearse } from './model-gateway';
import { scriptedPlanner } from './planner';

/**
 * Outside production, an agent with no key still gets the whole thinking flow: routing,
 * reservations, the ledger, the usage view. Answers come from the fake gateway and are labelled as
 * rehearsals, and their tokens are priced from the catalogue. A `plan` turn is answered by the
 * scripted planner, which proposes actions in the shape a real model must (agents stage 6). An
 * agent with a key of its own gets the real model. Production never wraps its gateway in this.
 */
export function withRehearsal(real: ModelGateway): ModelGateway {
	const fake = createFakeGateway({
		host: real.host,
		script: (request) =>
			request.trace.task === 'plan' ? scriptedPlanner(request) : rehearse(request)
	});
	return {
		host: real.host,
		complete: async (request) => (request.key ? real.complete(request) : fake.complete(request))
	};
}
