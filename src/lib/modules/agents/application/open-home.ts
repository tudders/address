import type { Page } from '$lib/shared/keyset-cursor';
import { pageLimit, type AgentListing, type AgentProfile } from '../domain/agent';
import { parseInboxQuery, type InboxEntry } from '../domain/item';
import type { Message } from '../domain/message';
import type { Receipt } from '../domain/receipt';
import type { IssuedAddress } from '../domain/mail-address';
import type { HookSecret, ItemView } from '../ports/agent-homes';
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
	readonly listing: AgentListing;
	/** Each read is a call to the home, made only when asked for, so a caller pays for what it uses. */
	profile(): Promise<AgentProfile | null>;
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
	/** The webhook signing secret, for the owner's eyes. Null until they make one. */
	hookSecret(): Promise<HookSecret | null>;
	/** Every mail address the agent has issued, revoked ones included, newest first. */
	addresses(cursor?: string | null, limit?: number): Promise<Page<IssuedAddress>>;
}

/**
 * Finds an agent through the directory, scoped to the caller's organisation. Null means "not found"
 * whether the agent does not exist or belongs to someone else: the answer to an outsider must not
 * reveal which. Opening wakes nothing. The home is called only by the reads the caller makes.
 */
export async function openHome(
	deps: AgentsDependencies,
	input: { organizationId: string; agentId: string }
): Promise<OpenedHome | null> {
	const listing = await deps.directory.findInOrganisation(input.organizationId, input.agentId);
	if (!listing) return null;

	return {
		listing,
		profile: () => deps.homes.profile(listing.agentId),
		trail: (cursor = null, limit) => deps.homes.trail(listing.agentId, cursor, pageLimit(limit)),
		messages: (after = null, limit) =>
			deps.homes.messages(listing.agentId, after, pageLimit(limit)),
		async inbox(request = {}) {
			const query = parseInboxQuery({ ...request, limit: pageLimit(request.limit) });
			return deps.homes.inbox(listing.agentId, query);
		},
		item: (itemId) => deps.homes.item(listing.agentId, itemId),
		hookSecret: () => deps.homes.hookSecret(listing.agentId),
		addresses: (cursor = null, limit) =>
			deps.homes.addresses(listing.agentId, cursor, pageLimit(limit))
	};
}
