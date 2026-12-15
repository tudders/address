import { durableObject } from '$lib/platform/cloudflare/durable-objects';
import type { AgentListing } from '../../domain/agent';
import {
	AddressNotFoundError,
	AgentNotFoundError,
	ApprovalConflictError,
	ApprovalNotFoundError,
	ClientIdConflictError,
	HookNotFoundError,
	InvalidCursorError
} from '../../domain/errors';
import { liveViewerHeader, type LiveViewer } from '../../domain/live';
import type { AgentHomes, HomeKey } from '../../ports/agent-homes';
import type { TurnHomes } from '../../ports/turn-homes';
import type { HomeRefusal } from './agent-home.do';
import { liveCatchUpHeader, liveRefusal } from './live-sockets';

// Every agent's home is the Durable Object named by its agent id. There is no provisioning: birth is
// the first write, and a name that was never born stores nothing.
//
// The home checks ownership itself (stage 4): every owner-scoped call carries the caller's
// organisation, and the home answers `not_found` for a mismatch. A home born before stage 4 has no
// owner recorded and answers `unowned`. Only then is the directory read, once, to adopt it, and the
// call is asked again. Remove `ownerOf` when every listed home has been adopted.
//
// Every method is `async` on purpose. A Durable Object stub returns a `JsRpcPromise`, which is
// thenable but not a native Promise: its `then` throws unless both arguments are functions. Svelte's
// server-side `{#await}` calls `promise.then(null, noop)`, so a raw RPC promise streamed from a page
// load breaks server rendering with a 500. Awaiting here hands every caller a native Promise.

export interface AgentHomesOptions {
	/** The directory's listing for an agent: only for adopting a home born before stage 4. */
	readonly ownerOf: (agentId: string) => Promise<AgentListing | null>;
}

type Home = ReturnType<typeof stubOf>;

function stubOf(namespace: Env['AGENT_HOME'], agentId: string) {
	// Every home today has no jurisdiction. Ids do not carry one yet; see stage 4's plan.
	return durableObject(namespace, agentId, null);
}

const isRefusal = (answer: unknown): answer is HomeRefusal =>
	answer === 'not_found' || answer === 'unowned';

/** The home answers a bad chat cursor with a value; here it becomes the domain's error. */
function cursorChecked<T>(answer: T | 'invalid_cursor'): T {
	if (answer === 'invalid_cursor') throw new InvalidCursorError();
	return answer;
}

/** The headers of a client's upgrade that the home's own upgrade needs. */
const upgradeHeaders = ['upgrade', 'connection', 'sec-websocket-key', 'sec-websocket-version'];

/** The upgrade as the home receives it: the client's handshake, and the viewer the route checked. */
function liveRequest(request: Request, viewer: LiveViewer): Request {
	const headers = new Headers();
	for (const name of upgradeHeaders) {
		const value = request.headers.get(name);
		if (value !== null) headers.set(name, value);
	}
	if (!headers.has('upgrade')) headers.set('upgrade', 'websocket');
	headers.set(liveViewerHeader, JSON.stringify(viewer));
	return new Request('https://agent-home/live', { headers });
}

export function createAgentHomes(
	namespace: Env['AGENT_HOME'],
	options: AgentHomesOptions
): AgentHomes {
	const home = (agentId: string): Home => stubOf(namespace, agentId);

	/** Records a pre-stage-4 home's owner from its listing. False when there is no listing. */
	async function adopt(agentId: string, stub: Home): Promise<boolean> {
		const listing = await options.ownerOf(agentId);
		if (!listing) return false;
		await stub.adopt({
			organizationId: listing.organizationId,
			bornBy: `user:${listing.bornByUserId}`,
			jurisdiction: listing.jurisdiction
		});
		return true;
	}

	/** Runs an owner-scoped call, adopting the home once if it has no owner yet. */
	async function owned<T>(
		key: HomeKey,
		call: (stub: Home) => Promise<T | HomeRefusal>
	): Promise<T> {
		const stub = home(key.agentId);
		let answer = await call(stub);
		if (answer === 'unowned' && (await adopt(key.agentId, stub))) answer = await call(stub);
		if (isRefusal(answer)) throw new AgentNotFoundError();
		return answer;
	}

	return {
		birth: async (birth) => await home(birth.agentId).birth(birth),
		profile: (key) => owned(key, async (stub) => await stub.profile(key.organizationId)),
		amend: (key, change) =>
			owned(key, async (stub) => await stub.amend(key.organizationId, change)),
		trail: (key, cursor, limit) =>
			owned(key, async (stub) => await stub.trail(key.organizationId, cursor, limit)),
		async post(key, post) {
			const posted = await owned(key, async (stub) => await stub.post(key.organizationId, post));
			// The refusal becomes a domain error here, because errors lose their class crossing RPC.
			if (posted === 'conflict') throw new ClientIdConflictError();
			return posted;
		},
		messages: async (key, after, limit) =>
			cursorChecked(
				await owned(key, async (stub) => await stub.messages(key.organizationId, after, limit))
			),
		latest: async (key, before, limit) =>
			cursorChecked(
				await owned(key, async (stub) => await stub.latest(key.organizationId, before, limit))
			),
		opening: (key) => owned(key, async (stub) => await stub.opening(key.organizationId)),
		async live(key, viewer, request) {
			const stub = home(key.agentId);
			const upgrade = () =>
				stub.fetch(liveRequest(request, { ...viewer, organizationId: key.organizationId }));
			let response = await upgrade();
			// A home born before stage 4 is adopted once, as `owned` does, and asked again.
			if (response.status === 409 && (await adopt(key.agentId, stub))) response = await upgrade();
			if (response.status === 409) return liveRefusal(404, 'not_found');
			// A response from a stub has immutable headers, and SvelteKit adds its own to whatever an
			// endpoint returns. So both answers are made again here, mutable.
			if (response.status !== 101) return new Response(response.body, response);
			return new Response(null, {
				status: 101,
				webSocket: response.webSocket,
				headers: { [liveCatchUpHeader]: response.headers.get(liveCatchUpHeader) ?? '0' }
			});
		},
		dropViewer: async (agentId, viewer) => await home(agentId).dropViewer(viewer),
		async arrive(agentId, arrival) {
			const arrived = await home(agentId).arrive(arrival);
			if (arrived === 'not_found') throw new AgentNotFoundError();
			return arrived;
		},
		inbox: (key, query) => owned(key, async (stub) => await stub.inbox(key.organizationId, query)),
		item: (key, itemId) => owned(key, async (stub) => await stub.item(key.organizationId, itemId)),
		receiveHook: async (agentId, input) => await home(agentId).receiveHook(input),
		issueHook: (key, issue) =>
			owned(key, async (stub) => await stub.issueHook(key.organizationId, issue)),
		hooks: (key, cursor, limit) =>
			owned(key, async (stub) => await stub.hooks(key.organizationId, cursor, limit)),
		async revokeHook(key, hookId, change) {
			const revoked = await owned(
				key,
				async (stub) => await stub.revokeHook(key.organizationId, hookId, change)
			);
			if (!revoked) throw new HookNotFoundError();
			return revoked;
		},
		legacyHook: (key) => owned(key, async (stub) => await stub.legacyHook(key.organizationId)),
		issueAddress: (key, issue) =>
			owned(key, async (stub) => await stub.issueAddress(key.organizationId, issue)),
		addresses: (key, cursor, limit) =>
			owned(key, async (stub) => await stub.addresses(key.organizationId, cursor, limit)),
		async admit(agentId, addressId, seen) {
			const stub = home(agentId);
			let admitted = await stub.admit(addressId, seen);
			if (admitted === 'unowned' && (await adopt(agentId, stub))) {
				admitted = await stub.admit(addressId, seen);
			}
			return admitted === 'unowned' ? null : admitted;
		},
		async revokeAddress(key, addressId, change) {
			const revoked = await owned(
				key,
				async (stub) => await stub.revokeAddress(key.organizationId, addressId, change)
			);
			if (!revoked) throw new AddressNotFoundError();
			return revoked;
		},
		approvals: (key, status, cursor, limit) =>
			owned(key, async (stub) => await stub.approvals(key.organizationId, status, cursor, limit)),
		async resolveApproval(key, approvalId, change) {
			const resolved = await owned(
				key,
				async (stub) => await stub.resolveApproval(key.organizationId, approvalId, change)
			);
			if (resolved === 'conflict') throw new ApprovalConflictError();
			if (!resolved) throw new ApprovalNotFoundError();
			return resolved;
		},
		birthOf: async (agentId) => await home(agentId).birthOf(),
		// Recall R2, workstream B.
		recallStatus: async () => {
			throw new Error('R2: not built (workstream B)');
		},
		changeRecall: async () => {
			throw new Error('R2: not built (workstream B)');
		},
		loadRecallFixture: async () => {
			throw new Error('R2: not built (workstream B)');
		}
	};
}

/**
 * The home as the turns consumer sees it: internal calls by agent id, never an owner's. Each awaits
 * the stub for the same reason as above.
 */
export function createTurnHomes(namespace: Env['AGENT_HOME']): TurnHomes {
	const home = (agentId: string) => stubOf(namespace, agentId);
	return {
		turnContext: async (agentId, messageId, attempt) =>
			await home(agentId).turnContext(messageId, attempt),
		actionContext: async (agentId, actionId) => await home(agentId).actionContext(actionId),
		// Recall R2, workstream B: `recall`, `recordRead`, and `propose`'s `extras`, `complete`'s
		// `recall`, and `settle`'s `notes` carried to the home.
		recall: async () => {
			throw new Error('R2: not built (workstream B)');
		},
		recordRead: async () => {
			throw new Error('R2: not built (workstream B)');
		},
		propose: async (agentId, messageId, proposals, tainted) =>
			await home(agentId).propose(messageId, proposals, tainted),
		complete: async (agentId, actionId, outcome, say) =>
			await home(agentId).complete(actionId, outcome, say),
		settle: async (agentId, messageId, outcome) => await home(agentId).settle(messageId, outcome),
		stream: async (agentId, chunk) => await home(agentId).stream(chunk)
	};
}
