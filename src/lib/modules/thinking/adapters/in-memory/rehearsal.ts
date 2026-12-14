import type { ModelGateway } from '../../ports/model-gateway';
import { rehearsalExtractor } from './extractor';
import { createFakeGateway, rehearse } from './model-gateway';
import { scriptedPlanner } from './planner';

/**
 * Outside production, an agent with no key still gets the whole thinking flow: routing,
 * reservations, the ledger, the usage view. Answers come from the fake gateway and are labelled as
 * rehearsals, and their tokens are priced from the catalogue. A `plan` turn is answered by the
 * scripted planner, which proposes actions in the shape a real model must (agents stage 6). An
 * agent with a key of its own gets the real model. Production never wraps its gateway in this.
 *
 * `paceMs` spaces the fake model's words (agents stage 8), so a live preview can be seen arriving
 * in a browser test. The scripted planner still reads the instruction under a mail's or a webhook's
 * header: pacing changes when the words are said, never which words.
 *
 * An `extract` thought (agents recall R1) is answered by the rule-based rehearsal extractor, in the
 * JSON shape a real model is asked for. Nothing listens to an extraction, so it is never paced.
 */
export function withRehearsal(real: ModelGateway, options: { paceMs?: number } = {}): ModelGateway {
	const fake = createFakeGateway({
		host: real.host,
		paceMs: options.paceMs,
		script: (request) => {
			if (request.trace.task === 'plan') return scriptedPlanner(request);
			if (request.trace.task === 'extract') return rehearsalExtractor(request);
			return rehearse(request);
		}
	});
	return {
		host: real.host,
		complete: async (request) => (request.key ? real.complete(request) : fake.complete(request))
	};
}
