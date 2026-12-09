import type { ModelGateway } from '../../ports/model-gateway';
import { createFakeGateway } from './model-gateway';

/**
 * Outside production, an organisation with no model key still gets the whole thinking flow: routing,
 * reservations, the ledger, the usage view. Answers come from the fake gateway and are labelled as
 * rehearsals, and their tokens are priced from the catalogue. An organisation that has connected a
 * key gets the real model. Production never wraps its gateway in this.
 */
export function withRehearsal(real: ModelGateway): ModelGateway & {
	rehearsing(organizationId: string): Promise<boolean>;
} {
	const fake = createFakeGateway({ host: real.host });
	const rehearsing = async (organizationId: string) => !(await real.connected(organizationId));

	return {
		host: real.host,
		rehearsing,
		connected: async () => true,
		complete: async (request) =>
			(await rehearsing(request.organizationId)) ? fake.complete(request) : real.complete(request)
	};
}
