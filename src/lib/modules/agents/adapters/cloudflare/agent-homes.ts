import {
	AddressNotFoundError,
	ClientIdConflictError,
	HomeUnavailableError
} from '../../domain/errors';
import type { AgentHomes } from '../../ports/agent-homes';

// Every agent's home is the Durable Object named by its agent id. There is no provisioning: the
// first call to a name creates the object.
//
// Every method is `async` on purpose. A Durable Object stub returns a `JsRpcPromise`, which is
// thenable but not a native Promise: its `then` throws unless both arguments are functions. Svelte's
// server-side `{#await}` calls `promise.then(null, noop)`, so a raw RPC promise streamed from a page
// load breaks server rendering with a 500. Awaiting here hands every caller a native Promise.
export function createAgentHomes(namespace: Env['AGENT_HOME']): AgentHomes {
	const home = (agentId: string) => namespace.get(namespace.idFromName(agentId));
	// The directory listed this agent, so its home must have been born. If it hasn't, the two stores
	// disagree. Report that as a home problem, never as "not found".
	const unborn = () => new HomeUnavailableError('the home has no profile');

	return {
		birth: async (birth) => await home(birth.agentId).birth(birth),
		profile: async (agentId) => await home(agentId).profile(),
		async amend(agentId, change) {
			const amended = await home(agentId).amend(change);
			if (!amended) throw unborn();
			return amended;
		},
		trail: async (agentId, cursor, limit) => await home(agentId).trail(cursor, limit),
		async post(agentId, post) {
			const posted = await home(agentId).post(post);
			// Errors lose their class crossing RPC, so the home answers with a value and the refusal
			// becomes a domain error here.
			if (posted === 'conflict') throw new ClientIdConflictError();
			if (!posted) throw unborn();
			return posted;
		},
		messages: async (agentId, after, limit) => await home(agentId).messages(after, limit),
		async arrive(agentId, arrival) {
			const arrived = await home(agentId).arrive(arrival);
			if (!arrived) throw unborn();
			return arrived;
		},
		inbox: async (agentId, query) => await home(agentId).inbox(query),
		item: async (agentId, itemId) => await home(agentId).item(itemId),
		hookSecret: async (agentId) => await home(agentId).hookSecret(),
		async rotateHookSecret(agentId, change) {
			const rotated = await home(agentId).rotateHookSecret(change);
			if (!rotated) throw unborn();
			return rotated;
		},
		async issueAddress(agentId, issue) {
			const issued = await home(agentId).issueAddress(issue);
			if (!issued) throw unborn();
			return issued;
		},
		addresses: async (agentId, cursor, limit) => await home(agentId).addresses(cursor, limit),
		address: async (agentId, addressId) => await home(agentId).address(addressId),
		async revokeAddress(agentId, addressId, change) {
			const revoked = await home(agentId).revokeAddress(addressId, change);
			if (!revoked) throw new AddressNotFoundError();
			return revoked;
		}
	};
}
