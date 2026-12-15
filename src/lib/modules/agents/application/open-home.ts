import type { Page } from '$lib/shared/keyset-cursor';
import { pageLimit, type AgentProfile } from '../domain/agent';
import type { ApprovalStatus, ApprovalView } from '../domain/approval';
import { parseInboxQuery, type InboxEntry } from '../domain/item';
import { liveRules, type LiveViewer } from '../domain/live';
import type { Message } from '../domain/message';
import type { Receipt } from '../domain/receipt';
import type { IssuedAddress } from '../domain/mail-address';
import type { RecallChange, RecallStatus } from '../domain/recall';
import type {
	AgentOpening,
	HomeKey,
	ItemView,
	LatestMessages,
	LegacyHook,
	ListedHook,
	LoadedRecallFixture,
	RecallFixtureOptions
} from '../ports/agent-homes';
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
	/**
	 * Every first read of the agent page in one call to the home (agents stage 8): the profile, the
	 * latest messages, and the first page of each section. The same for every member, and never a
	 * secret.
	 */
	opening(): Promise<AgentOpening>;
	trail(cursor?: string | null, limit?: number): Promise<Page<Receipt>>;
	/** The conversation's change feed after `after`, oldest change first (see `AgentHomes`). */
	messages(after?: string | null, limit?: number): Promise<Page<Message>>;
	/**
	 * The newest messages by arrival, 50 at a time and 100 at most, with the feed's `head`. `before`
	 * is a previous page's `older`. Throws `InvalidCursorError` for a cursor this conversation never
	 * gave out, as `messages` does for `after`.
	 */
	latest(before?: string | null, limit?: number): Promise<LatestMessages>;
	/**
	 * Hands a WebSocket upgrade to the home, for a viewer whose session and member row the caller
	 * has already checked. Answers the `101`, or the home's refusal as JSON (see `AgentHomes.live`).
	 */
	live(viewer: Omit<LiveViewer, 'organizationId'>, request: Request): Promise<Response>;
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
	/** Recall R2: the owner's recall settings and progress. Any member may read them. */
	recall(): Promise<RecallStatus>;
	/**
	 * Recall R2: changes the recall settings. Whether the caller may (`agent: manage`) is checked
	 * before this, where the session is. `by` is `user:<id>`.
	 */
	changeRecall(change: RecallChange, by: string): Promise<RecallStatus>;
	/** Recall R2, test only: refused unless the home's `APP_ENV` is `test`. */
	loadRecallFixture(options: RecallFixtureOptions): Promise<LoadedRecallFixture>;
}

/** A history page's size: 50 unless asked, 100 at most (`liveRules`). */
export function historyLimit(requested: number | null | undefined): number {
	if (!requested || !Number.isSafeInteger(requested) || requested < 1) {
		return liveRules.historyDefault;
	}
	return Math.min(requested, liveRules.historyMax);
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
		opening: () => deps.homes.opening(key),
		trail: (cursor = null, limit) => deps.homes.trail(key, cursor, pageLimit(limit)),
		messages: (after = null, limit) => deps.homes.messages(key, after, pageLimit(limit)),
		latest: (before = null, limit) => deps.homes.latest(key, before, historyLimit(limit)),
		live: (viewer, request) => deps.homes.live(key, viewer, request),
		async inbox(request = {}) {
			const query = parseInboxQuery({ ...request, limit: pageLimit(request.limit) });
			return deps.homes.inbox(key, query);
		},
		item: (itemId) => deps.homes.item(key, itemId),
		hooks: (cursor = null, limit) => deps.homes.hooks(key, cursor, pageLimit(limit)),
		legacyHook: () => deps.homes.legacyHook(key),
		addresses: (cursor = null, limit) => deps.homes.addresses(key, cursor, pageLimit(limit)),
		approvals: (status = null, cursor = null, limit) =>
			deps.homes.approvals(key, status, cursor, pageLimit(limit)),
		recall: () => deps.homes.recallStatus(key),
		changeRecall: (change, by) => deps.homes.changeRecall(key, change, by),
		loadRecallFixture: (options) => deps.homes.loadRecallFixture(key, options)
	};
}
