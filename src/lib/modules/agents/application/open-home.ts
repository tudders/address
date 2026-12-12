import type { Page } from '$lib/shared/keyset-cursor';
import { pageLimit, type AgentProfile } from '../domain/agent';
import type { ApprovalStatus, ApprovalView } from '../domain/approval';
import { parseInboxQuery, type InboxEntry } from '../domain/item';
import type { Message } from '../domain/message';
import type { Receipt } from '../domain/receipt';
import type { IssuedAddress } from '../domain/mail-address';
import type { HomeKey, ItemView, LegacyHook, ListedHook } from '../ports/agent-homes';
import type { AgentsDependencies } from './dependencies';

/** An inbox read as a client asks for it: every filter optional, `before` a previous `next`. */
export interface InboxRequest {
	readonly q?: string | null;
	readonly channel?: string | null;
	readonly author?: string | null;
	readonly locale?: string | null;
	readonly before?: string | null;
	readonly limit?: number;
}

export interface OpenedHome {
	readonly agentId: string;
	/**
	 * Each read is one call to the home, made only when asked for, so a caller pays for what it uses.
	 * The home checks the caller's organisation on every read: each throws `AgentNotFoundError` when
	 * the agent was never born or belongs to someone else.
	 */
	profile(): Promise<AgentProfile>;
	trail(cursor?: string | null, limit?: number): Promise<Page<Receipt>>;
	/** The conversation's change feed after `after`, oldest change first (see `AgentHomes`). */
	messages(after?: string | null, limit?: number): Promise<Page<Message>>;
	/**
	 * Every channel, newest first, filtered and searched. Throws `InvalidInboxQueryError` for a query
	 * that can't be answered as written.
	 */
	inbox(request?: InboxRequest): Promise<Page<InboxEntry>>;
	/** One item and the graph around it. Null when the inbox holds no such item. */
	item(itemId: string): Promise<ItemView | null>;
	/** Every hook the agent has issued, revoked ones included, newest first. Never a secret. */
	hooks(cursor?: string | null, limit?: number): Promise<Page<ListedHook>>;
	/** The hook made from the pre-stage-7 secret, for an admin's eyes. Null when there was none. */
	legacyHook(): Promise<LegacyHook | null>;
	/** Every mail address the agent has issued, revoked ones included, newest first. */
	addresses(cursor?: string | null, limit?: number): Promise<Page<IssuedAddress>>;
	/** Approvals newest first, optionally of one status. Any member may read them. */
	approvals(
		status?: ApprovalStatus | null,
		cursor?: string | null,
		limit?: number
	): Promise<Page<ApprovalView>>;
}

/** The owner-scoped key for a request: the agent, and the caller's organisation. Nothing else. */
export function keyOf(input: { agentId: string; organizationId: string }): HomeKey {
	return { agentId: input.agentId, organizationId: input.organizationId };
}

/**
 * The caller's organisation's view of one agent's home. Opening reads nothing and wakes nothing: the
 * directory is not asked, and the home answers "not found" on the first read when the caller's
 * organisation does not own it, which is the same answer whether the agent does not exist or
 * belongs to someone else.
 */
export function openHome(
	deps: AgentsDependencies,
	input: { organizationId: string; agentId: string }
): OpenedHome {
	const key = keyOf(input);
	return {
		agentId: key.agentId,
		profile: () => deps.homes.profile(key),
		trail: (cursor = null, limit) => deps.homes.trail(key, cursor, pageLimit(limit)),
		messages: (after = null, limit) => deps.homes.messages(key, after, pageLimit(limit)),
		async inbox(request = {}) {
			const query = parseInboxQuery({ ...request, limit: pageLimit(request.limit) });
			return deps.homes.inbox(key, query);
		},
		item: (itemId) => deps.homes.item(key, itemId),
		hooks: (cursor = null, limit) => deps.homes.hooks(key, cursor, pageLimit(limit)),
		legacyHook: () => deps.homes.legacyHook(key),
		addresses: (cursor = null, limit) => deps.homes.addresses(key, cursor, pageLimit(limit)),
		approvals: (status = null, cursor = null, limit) =>
			deps.homes.approvals(key, status, cursor, pageLimit(limit))
	};
}
