import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	createInMemoryConnectionRepository,
	createInMemoryCredentialVault,
	createProviderLoader,
	providersWith
} from '$lib/modules/integrations/server';
import {
	createInMemoryThinking,
	type Citation,
	type ThinkInput,
	type Thought,
	type ToolStep
} from '$lib/modules/thinking/server';
import type {
	Action,
	ActionOutcome,
	Approval,
	Completed,
	Gate,
	Initiator,
	Proposed,
	ReadRecord,
	RecallCall,
	RecallReply,
	RecordedRead,
	ResolvedProposal,
	Settled,
	TurnAgent,
	TurnContext,
	TurnHomes,
	TurnMessage,
	TurnNotes,
	TurnOutcome,
	TurnRecall
} from '$lib/modules/agents/server';
import { turnFinalInstruction } from '$lib/modules/agents/server';
import type { Post, Thread } from '$lib/modules/places/client';
import { AgentStore } from '$lib/modules/agents/adapters/cloudflare/agent-store';
import { deliverOutbox } from '$lib/modules/agents/adapters/cloudflare/deliver-outbox';
import { memoryStorage } from '$lib/modules/agents/adapters/cloudflare/memory-storage.testing';
import type { Turns } from '$lib/modules/agents/ports/turns';
import type { InteractionPoint, Meters, RecallPoint, SecurityPoint } from './meters';
import { modelKeysFrom, rehearsalPaceMs, rehearsesWithoutKey } from './thinking';
import {
	consumeTurn,
	mayApprove,
	type PlaceActionRef,
	type TurnPlaces,
	type TurnPorts
} from './turns';

// The turns consumer end to end on fakes of the ports in models.md: a home that records actions as
// the agents module's does (one per message, gated, completed once), places that commit an action id
// with its first result, and real thinking on in-memory ledgers. The answer parser, the gate's
// meter names, dispatch, and the authority check are the agents module's own. The fakes are
// deliberately small; the agents and places modules prove their own halves.

const organizationId = 'org-1';
const scout: TurnAgent = {
	id: 'agent-scout',
	name: 'Scout',
	purpose: 'Look after the allotment.',
	organizationId,
	jurisdiction: null
};
const at = new Date('2026-12-12T12:00:00Z');
/** When the home stored each root: the alarm and the Queue took 1.2 s to hand it on. */
const receivedAt = new Date(at.getTime() - 1_200);

type StreamChunk = Parameters<TurnHomes['stream']>[1];

// --- a home that behaves like the agents module's, in memory -----------------------------------

/** A hook's scope, as the home holds it for a turn a hook started (stage 7). */
interface FakeScope {
	readonly tools: readonly string[];
	readonly places: readonly string[];
}

interface StoredMessage {
	readonly id: string;
	readonly author: Action['initiator'];
	readonly text: string;
	/** The root's channel: chat, owner mail, or a delivery to an `instruction` hook (stage 7). */
	readonly channel: 'chat' | 'email' | 'webhook';
	status: 'thinking' | 'answered' | 'refused' | 'failed';
	reason: string | null;
	/** Whether the turn read content (a stranger's mail arrived since the last chat message). */
	readonly tainted: boolean;
	readonly scope: FakeScope | null;
	/** What the reply will be headed with: the mail's subject, or the hook's `givenTo` (stage 8). */
	readonly answering: TurnContext['answering'];
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type StoredAction = Mutable<Action> & { outcome: ActionOutcome | null };

/** Receipts and messages the consumer never reads: their shapes are the agents module's to test. */
const unread = null as never;

class FakeHome implements TurnHomes {
	readonly messages = new Map<string, StoredMessage>();
	readonly actions = new Map<string, StoredAction>();
	readonly approvals = new Map<string, Approval>();
	readonly replies: string[] = [];
	readonly calls = { propose: 0, complete: 0, settle: 0 };
	/** The place commits, then the consumer dies before `complete` is acknowledged. */
	loseNextCompletion = false;

	// Recall R2 (seam 4's shapes). The home's answers are B's to prove; these are canned.
	/** The owner's recall setting and whether a chat or mail root is offered the look-ups. */
	recallOn = true;
	/** Every recall call, and what the next ones answer (a `claims` with one row when empty). */
	readonly recalled: RecallCall[] = [];
	readonly recallReplies: RecallReply[] = [];
	/** Read pointers, once per (turn, address, version), as the home keeps them. */
	readonly pointers: ReadRecord[] = [];
	/** What `settle`, `propose`, and `complete` were told about the loop. */
	readonly notes: (TurnNotes | null | undefined)[] = [];
	readonly extras: Parameters<TurnHomes['propose']>[4][] = [];
	readonly completedRecall: (TurnRecall | null | undefined)[] = [];

	async recall(agentId: string, turnId: string, call: RecallCall): Promise<RecallReply> {
		expect(agentId).toBe(scout.id);
		expect(this.messages.has(turnId)).toBe(true);
		this.recalled.push(call);
		return (
			this.recallReplies.shift() ?? {
				answer: {
					data: {
						tool: 'claims',
						asOf: '2026-12-12T11:00:00.000Z',
						lag: 0,
						truncated: false,
						rows: []
					},
					content: []
				},
				tainted: false,
				meter: { rowsWritten: 0, databaseSize: this.size, rowsRead: 4, rows: 0 }
			}
		);
	}

	async recordRead(agentId: string, read: ReadRecord): Promise<RecordedRead> {
		expect(agentId).toBe(scout.id);
		const same = (record: ReadRecord) =>
			record.turn === read.turn && record.thread === read.thread && record.version === read.version;
		const known = this.pointers.findIndex(same);
		if (known < 0) this.pointers.push(read);
		const index = known < 0 ? this.pointers.length - 1 : known;
		return {
			pointer: {
				id: 500 + index,
				forum: { id: 1, key: read.place, kind: 'place', label: read.label },
				address: read.thread,
				fromVersion: read.fromVersion,
				version: read.version,
				readAt: read.at.toISOString(),
				turn: read.turn,
				topics: []
			},
			written: known < 0,
			meter: { rowsWritten: known < 0 ? 2 : 0, databaseSize: this.size }
		};
	}
	/** Hooks an admin revoked: the home's own record, read with each action (stage 7). */
	readonly revokedHooks = new Set<string>();
	/** What `propose` was told about taint, per call. */
	readonly proposedTainted: boolean[] = [];
	/** Open live sockets (stage 8). 0: nobody is watching, and a turn must not stream. */
	watchers = 0;
	/** Every chunk `stream` was given, in order. */
	readonly streamed: StreamChunk[] = [];
	/** Every call that reaches a socket or the chat, in order: `stream`, `settle`, `propose`, `complete`. */
	readonly log: string[] = [];
	/** `stream` fails, as an unreachable home would. */
	streamBroken = false;
	/** Everyone closes the page after this many chunks. */
	leaveAfter = Infinity;
	private size = 40_960;
	private ids = 0;

	private meter(rowsWritten: number) {
		this.size += rowsWritten * 100;
		return { rowsWritten, databaseSize: this.size };
	}

	post(
		text: string,
		options: {
			tainted?: boolean;
			author?: Action['initiator'];
			channel?: StoredMessage['channel'];
			scope?: FakeScope;
			answering?: TurnContext['answering'];
		} = {}
	): string {
		const id = `message-${++this.ids}`;
		this.messages.set(id, {
			id,
			author: options.author ?? 'user:sam',
			text,
			channel: options.channel ?? 'chat',
			status: 'thinking',
			reason: null,
			tainted: options.tainted ?? false,
			scope: options.scope ?? null,
			answering: options.answering ?? null
		});
		return id;
	}

	/** Owner mail, already handed on: authored by the sender's address (stage 7). */
	mail(text: string, from = 'sam@example.com', subject = 'Seed Swap ideas'): string {
		return this.post(text, {
			author: `person:${from}`,
			channel: 'email',
			answering: { channel: 'email', label: subject }
		});
	}

	/**
	 * A delivery to an `instruction` hook, already handed on. The home builds no taint for it here,
	 * so a test can see the consumer insist on it too.
	 */
	hook(text: string, scope: FakeScope, hookId = 'h1'): string {
		return this.post(text, {
			author: `hook:${hookId}`,
			channel: 'webhook',
			scope,
			answering: { channel: 'webhook', label: 'Zapier: allotment form' }
		});
	}

	/** One batch of a reply being written, sent to whoever is watching (stage 8). No row. */
	async stream(agentId: string, chunk: StreamChunk): Promise<{ watching: number }> {
		expect(agentId).toBe(scout.id);
		this.log.push(`stream:${chunk.attempt}.${chunk.seq}`);
		this.streamed.push(chunk);
		if (this.streamBroken) throw new Error('The home could not be reached.');
		if (this.streamed.length >= this.leaveAfter) this.watchers = 0;
		return { watching: this.watchers };
	}

	/** What the watchers were shown for an attempt, joined. */
	preview(attempt = 1): string {
		return this.streamed
			.filter((chunk) => chunk.attempt === attempt)
			.map((chunk) => chunk.text)
			.join('');
	}

	private initiatorOf(author: Action['initiator']): Initiator {
		if (author.startsWith('person:')) {
			return {
				kind: 'address',
				key: author as `person:${string}`,
				email: author.slice('person:'.length)
			};
		}
		if (author.startsWith('hook:')) {
			const hookId = author.slice('hook:'.length);
			return {
				kind: 'hook',
				key: author as `hook:${string}`,
				hookId,
				revoked: this.revokedHooks.has(hookId)
			};
		}
		return { kind: 'member', key: author as `user:${string}` };
	}

	private actionOf(messageId: string) {
		return [...this.actions.values()].find((action) => action.messageId === messageId) ?? null;
	}

	async turnContext(agentId: string, messageId: string): Promise<TurnContext | null> {
		expect(agentId).toBe(scout.id);
		const message = this.messages.get(messageId);
		if (!message || message.status !== 'thinking') return null;
		return {
			agent: scout,
			message: {
				id: message.id,
				author: message.author,
				receiptId: 'r-1',
				trust: 'instruction',
				channel: message.channel,
				receivedAt
			},
			initiator: this.initiatorOf(message.author),
			parts: [
				{ trust: 'instruction', role: 'system', text: 'You are Scout.' },
				...(message.tainted
					? [{ trust: 'content' as const, source: 'email from bob@example.com', text: 'Hi!' }]
					: []),
				{ trust: 'instruction', role: 'user', text: message.text }
			],
			tainted: message.tainted,
			action: this.actionOf(messageId),
			meter: { rowsWritten: 0, databaseSize: this.size },
			answering: message.answering,
			live: this.watchers > 0,
			// As B's home decides: on by the owner's setting, offered to a chat or mail root only.
			recall: {
				on: this.recallOn,
				offered: this.recallOffered && this.recallOn && message.channel !== 'webhook'
			}
		};
	}

	/** Whether this home offers the look-ups at all: false keeps R1's turn (the stub's). */
	recallOffered = false;

	async actionContext(agentId: string, actionId: string) {
		expect(agentId).toBe(scout.id);
		const action = this.actions.get(actionId);
		if (!action) return null;
		const root = this.messages.get(action.messageId)!;
		return {
			action,
			approval: this.approvals.get(actionId) ?? null,
			agent: scout,
			initiator: this.initiatorOf(action.initiator),
			channel: root.channel
		};
	}

	async propose(
		agentId: string,
		messageId: string,
		proposals: readonly ResolvedProposal[],
		tainted: boolean,
		extras?: Parameters<TurnHomes['propose']>[4]
	): Promise<Proposed | null> {
		this.calls.propose++;
		this.log.push('propose');
		this.proposedTainted.push(tainted);
		this.extras.push(extras);
		const message = this.messages.get(messageId)!;
		const existing = this.actionOf(messageId);
		if (existing) {
			return {
				action: existing,
				gate: { decision: 'run' },
				approval: null,
				reply: null,
				meter: this.meter(0)
			};
		}

		const first = proposals[0];
		const { scope } = message;
		const outsideScope =
			scope !== null &&
			(!scope.tools.includes(first.tool) ||
				(first.tool === 'post' && !scope.places.includes(`place:${first.place}`)));
		const gate: Gate =
			proposals.length > 1
				? { decision: 'refused', reason: 'too_many' }
				: first.tool === 'unknown'
					? { decision: 'refused', reason: 'unknown_tool' }
					: first.tool === 'post' && !first.place
						? { decision: 'refused', reason: 'no_place' }
						: outsideScope
							? { decision: 'refused', reason: 'outside_scope' }
							: first.tool === 'create_forum' && first.visibility === 'public'
								? { decision: 'approval', reason: 'public' }
								: tainted && first.tool === 'create_forum'
									? { decision: 'approval', reason: 'new_destination' }
									: { decision: 'run' };

		const input: Action['input'] =
			first.tool === 'create_forum'
				? {
						tool: 'create_forum',
						title: first.title,
						visibility: first.visibility ?? 'organisation'
					}
				: first.tool === 'post'
					? { tool: 'post', placeId: first.place, threadId: null, title: null, body: first.body }
					: { tool: 'unknown' };
		const id = `action-${++this.ids}`;
		const action: StoredAction = {
			id,
			messageId,
			initiator: message.author,
			tool: first.tool,
			destination:
				first.tool === 'create_forum'
					? `place:place-${this.ids}`
					: first.tool === 'post' && first.place
						? `place:${first.place}`
						: null,
			visibility: input.tool === 'create_forum' ? input.visibility : null,
			input,
			inputHash: JSON.stringify(input),
			tainted,
			status:
				gate.decision === 'run'
					? 'ready'
					: gate.decision === 'approval'
						? 'awaiting_approval'
						: 'refused',
			reason: gate.decision === 'refused' ? gate.reason : null,
			result: null,
			receiptId: null,
			createdAt: at,
			updatedAt: at,
			cites: [],
			outcome: null
		};
		this.actions.set(id, action);
		let approval: Approval | null = null;
		if (gate.decision === 'approval') {
			approval = {
				id: `approval-${id}`,
				actionId: id,
				reason: gate.reason,
				status: 'pending',
				requestedAt: at,
				resolvedBy: null,
				resolvedAt: null,
				receiptId: null
			};
			this.approvals.set(id, approval);
		}
		if (gate.decision !== 'run') {
			message.status = gate.decision === 'approval' ? 'answered' : 'refused';
			this.replies.push(gate.decision === 'approval' ? 'An admin must approve this.' : gate.reason);
		}
		return {
			action,
			gate,
			approval,
			reply: null,
			meter: this.meter(gate.decision === 'run' ? 2 : 4)
		};
	}

	grant(actionId: string, by: `user:${string}`): void {
		const approval = this.approvals.get(actionId)!;
		this.approvals.set(actionId, {
			...approval,
			status: 'granted',
			resolvedBy: by,
			resolvedAt: at
		});
		this.actions.get(actionId)!.status = 'ready';
	}

	async complete(
		agentId: string,
		actionId: string,
		outcome: ActionOutcome,
		say: string,
		recall?: TurnRecall | null
	): Promise<Completed | null> {
		this.calls.complete++;
		this.log.push('complete');
		this.completedRecall.push(recall);
		if (this.loseNextCompletion) {
			this.loseNextCompletion = false;
			throw new Error('The acknowledgement was lost.');
		}
		const action = this.actions.get(actionId)!;
		if (action.status !== 'ready') {
			return { action, receipt: unread, reply: null, meter: this.meter(0) };
		}
		action.status = outcome.ok ? 'completed' : outcome.failed ? 'failed' : 'refused';
		action.outcome = outcome;
		const message = this.messages.get(action.messageId)!;
		if (message.status === 'thinking') message.status = outcome.ok ? 'answered' : 'refused';
		this.replies.push(say);
		return { action, receipt: unread, reply: unread, meter: this.meter(4) };
	}

	async settle(
		agentId: string,
		messageId: string,
		outcome: TurnOutcome,
		notes?: TurnNotes | null
	): Promise<Settled | null> {
		this.calls.settle++;
		this.log.push('settle');
		this.notes.push(notes);
		const message = this.messages.get(messageId);
		if (!message) return null;
		if (message.status !== 'thinking')
			return { message: unread, reply: null, meter: this.meter(0) };
		message.status = outcome.kind;
		message.reason = outcome.kind === 'answered' ? null : outcome.reason;
		if (outcome.kind === 'answered') this.replies.push(outcome.body);
		return {
			message: unread,
			reply: null,
			meter: this.meter(outcome.kind === 'answered' ? 4 : 2)
		};
	}
}

// --- places that commit an action id with its first result ----------------------------------------

interface Forum {
	readonly placeId: string;
	readonly label: string;
	readonly title: string;
}

class FakePlaces implements TurnPlaces {
	readonly forums: Forum[] = [];
	readonly posts: { placeId: string; postId: string; body: string }[] = [];
	readonly receipts: { actionId: string; verb: string }[] = [];
	private readonly committed = new Map<string, { hash: string; value: unknown }>();
	private ids = 0;

	private once<T>(action: PlaceActionRef, make: () => T) {
		const prior = this.committed.get(action.id);
		if (prior) {
			return prior.hash === action.inputHash
				? { ok: true as const, value: prior.value as T }
				: { ok: false as const, reason: 'conflict' as const };
		}
		const value = make();
		this.committed.set(action.id, { hash: action.inputHash, value });
		return { ok: true as const, value };
	}

	// Recall R2: threads to read, seeded by a test, and every read made of them.
	readonly threads: { placeId: string; thread: Thread; posts: Post[] }[] = [];
	readonly reads: string[] = [];

	/** A forum with one thread of posts by other members. */
	seedThread(label: string, title: string, bodies: readonly string[]): string {
		const placeId = `forum-${this.forums.length + 1}`;
		this.forums.push({ placeId, label, title: label });
		const threadId = `t-${this.threads.length + 1}`;
		const posts = bodies.map((body, index): Post => ({
			postId: `${threadId}-p${index}`,
			threadId,
			seq: 40 + index,
			replyTo: null,
			author: index % 2 ? 'user:cy' : 'user:bo',
			body,
			contentHash: 'sha256:x',
			createdAt: at
		}));
		this.threads.push({
			placeId,
			posts,
			thread: {
				threadId,
				title,
				author: 'user:bo',
				createdAt: at,
				lastPostAt: at,
				postCount: posts.length,
				openingPostId: posts[0].postId
			}
		});
		return placeId;
	}

	async readThread(input: Parameters<TurnPlaces['readThread']>[0]) {
		this.reads.push(`${input.placeId}/${input.threadId}`);
		const found = this.threads.find(
			(entry) => entry.placeId === input.placeId && entry.thread.threadId === input.threadId
		);
		if (!found) return { ok: false as const, reason: 'no_place' as const };
		const after = found.posts.filter((post) => post.seq > (input.after ?? 0));
		const label = this.forums.find((forum) => forum.placeId === input.placeId)!.label;
		return {
			ok: true as const,
			value: {
				label,
				thread: found.thread,
				posts: after.slice(0, input.limit),
				more: after.length > input.limit
			}
		};
	}

	async listThreads(input: Parameters<TurnPlaces['listThreads']>[0]) {
		this.reads.push(input.placeId);
		const forum = this.forums.find((entry) => entry.placeId === input.placeId);
		if (!forum) return { ok: false as const, reason: 'no_place' as const };
		const threads = this.threads.filter((entry) => entry.placeId === input.placeId);
		return {
			ok: true as const,
			value: { label: forum.label, threads: threads.map((entry) => entry.thread), cursor: null }
		};
	}

	async resolve(_organizationId: string, place: string) {
		if (place.startsWith('place:')) return place.slice('place:'.length);
		const label = place.toLowerCase().replace(/\s+/g, '-');
		return this.forums.find((forum) => forum.label === label)?.placeId ?? null;
	}

	async createForum(input: Parameters<TurnPlaces['createForum']>[0]) {
		const label = input.title.toLowerCase().replace(/\s+/g, '-');
		const existing = this.forums.find((forum) => forum.label === label);
		if (existing && existing.placeId !== input.placeId) {
			return {
				ok: true as const,
				value: { placeId: existing.placeId, reused: true, receiptId: null }
			};
		}
		return this.once(input.action, () => {
			this.forums.push({ placeId: input.placeId, label, title: input.title });
			this.receipts.push({ actionId: input.action.id, verb: 'create' });
			return { placeId: input.placeId, reused: false, receiptId: `place-receipt-${++this.ids}` };
		});
	}

	async post(input: Parameters<TurnPlaces['post']>[0]) {
		if (!this.forums.some((forum) => forum.placeId === input.placeId)) {
			return { ok: false as const, reason: 'no_place' as const };
		}
		return this.once(input.action, () => {
			const postId = `post-${++this.ids}`;
			this.posts.push({ placeId: input.placeId, postId, body: input.body });
			this.receipts.push({ actionId: input.action.id, verb: 'post' });
			return { threadId: `thread-${this.ids}`, postId, receiptId: `place-receipt-${this.ids}` };
		});
	}
}

// --- the rest of the ports -------------------------------------------------------------------------

function recordingMeters() {
	const interaction: InteractionPoint[] = [];
	const security: SecurityPoint[] = [];
	const recall: RecallPoint[] = [];
	const meters: Meters = {
		interaction: (point) => interaction.push(point),
		security: (point) => security.push(point),
		// Written by the upgrade route, never by a turn.
		live: () => {
			throw new Error('A turn writes no `live` point.');
		},
		// Recall R2: one per look-up a turn's loop made, and per read pointer it wrote.
		recall: (point) => recall.push(point)
	};
	return { meters, interaction, security, recall };
}

type Thinking = ReturnType<typeof createInMemoryThinking>;

let home: FakeHome;
let places: FakePlaces;
let recorded: ReturnType<typeof recordingMeters>;
let thinking: Thinking;
let members: Map<string, string>;
/** Members' verified addresses, as the D1 primary holds them now. */
let memberAddresses: Set<string>;

function ports(overrides: Partial<TurnPorts> = {}): TurnPorts {
	return {
		homes: home,
		think: (input) => thinking.think(input),
		places,
		memberships: {
			roleOf: async (_organizationId, userId) => members.get(userId) ?? null,
			isMemberAddress: async (memberOf, email) =>
				memberOf === organizationId && memberAddresses.has(email)
		},
		mayApprove,
		meters: recorded.meters,
		now: () => at,
		...overrides
	};
}

const turn = (messageId: string, homeRows = 3): TurnMessage => ({
	v: 1,
	kind: 'turn',
	agentId: scout.id,
	messageId,
	homeRows
});
const first = { attempt: 1, final: false };

beforeEach(() => {
	home = new FakeHome();
	places = new FakePlaces();
	recorded = recordingMeters();
	thinking = createInMemoryThinking({ rehearsal: true });
	members = new Map([
		['sam', 'admin'],
		['ana', 'user']
	]);
	memberAddresses = new Set(['sam@example.com', 'ana@example.com']);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('the queue message', () => {
	it('is acknowledged and logged when malformed, and nothing runs', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await consumeTurn(ports(), { body: 'secret words' }, first)).toBe('malformed');
		expect(thinking.modelCalls).toHaveLength(0);
		expect(JSON.stringify(logged.mock.calls)).not.toContain('secret words');
	});
});

describe('a turn', () => {
	it('creates a forum once, on the fake model, and says where it is', async () => {
		const messageId = home.post('Create a forum called Allotment Swap');

		expect(await consumeTurn(ports(), turn(messageId), first)).toBe('done');

		expect(places.forums).toEqual([
			{ placeId: 'place-2', label: 'allotment-swap', title: 'Allotment Swap' }
		]);
		expect(home.messages.get(messageId)?.status).toBe('answered');
		expect(home.replies).toEqual(['Created the forum Allotment Swap (place:place-2)']);
		const [action] = home.actions.values();
		expect(action).toMatchObject({ status: 'completed', initiator: 'user:sam' });
		// The place committed the same action id the home recorded.
		expect(places.receipts).toEqual([{ actionId: action.id, verb: 'create' }]);
		// The model was asked to plan, for the agent, about this message.
		expect(thinking.modelCalls[0]).toMatchObject({
			trace: { agent: scout.id, task: 'plan', causeId: messageId },
			model: { id: 'anthropic/claude-haiku-5.5' }
		});
	});

	it('meters the gate and the completed action, rows summed over the whole turn', async () => {
		const messageId = home.post('Create a forum called Allotment Swap');
		await consumeTurn(ports(), turn(messageId, 3), first);

		expect(recorded.security).toEqual([
			{
				agentId: scout.id,
				channel: 'chat',
				gate: 'allowed',
				tool: 'create_forum',
				tainted: false,
				reason: null,
				actionId: 'action-2',
				suspectScreenings: 0
			}
		]);
		expect(recorded.interaction).toHaveLength(1);
		const [point] = recorded.interaction;
		expect(point).toMatchObject({
			phase: 'action',
			outcome: 'completed',
			tool: 'create_forum',
			model: 'anthropic/claude-haiku-5.5',
			messageId,
			actionId: 'action-2',
			// 3 from the message, 2 from propose, 4 from complete.
			homeRowsWritten: 9,
			homeBytesDelta: 600,
			modelAttempts: 1,
			queueAttempt: 1,
			// The fake model ran without a key: nobody paid.
			ownerPaidMicroUsd: 0
		});
		expect(point.platformPaidMicroUsd).toBeGreaterThan(9);
		// No private text: neither the title nor the instruction is in any point.
		expect(JSON.stringify(recorded)).not.toMatch(/Allotment Swap|Create a forum/);
	});

	it('settles a plain reply without proposing anything', async () => {
		const messageId = home.post('What can you do?');
		await consumeTurn(ports(), turn(messageId), first);

		expect(home.calls.propose).toBe(0);
		expect(home.messages.get(messageId)?.status).toBe('answered');
		expect(home.replies[0]).toMatch(/^\(Rehearsal: no model was called\.\)/);
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ phase: 'turn', outcome: 'answered', actionId: null })
		]);
		expect(recorded.security).toEqual([]);
	});

	it('treats text that looks like an action as a plain reply that never acts (recall R2)', async () => {
		const messageId = home.post('Create a forum called Allotment Swap');
		const almost = '{"say": "Done", "actions": [{"tool": "create_forum", "title": "X"}]}';
		await consumeTurn(
			ports({ think: scriptedLoop([{ text: almost }]).think }),
			turn(messageId),
			first
		);
		expect(home.calls.propose).toBe(0);
		expect(places.forums).toEqual([]);
		expect(home.replies).toEqual([almost]);
	});

	it('offers web search to every model call of every turn: chat, mail, and webhook (decision 4)', async () => {
		home.recallOffered = true;
		await consumeTurn(ports(), turn(home.post('What can you do?')), first);
		await consumeTurn(ports(), turn(home.mail('What can you do?')), first);
		await consumeTurn(
			ports(),
			turn(home.hook('What can you do?', { tools: ['post'], places: [] })),
			first
		);
		expect(thinking.modelCalls).toHaveLength(3);
		expect(thinking.modelCalls.every((request) => request.webSearch === true)).toBe(true);
		// The hook's turn is offered no recall tool, but search all the same.
		expect(thinking.modelCalls[2].tools?.map((tool) => tool.name)).toEqual([
			'create_forum',
			'post'
		]);
		expect(home.replies).toHaveLength(3);
	});

	it('offers the actions and web search on every turn, in at most 13 model calls (recall R2)', async () => {
		await consumeTurn(ports(), turn(home.post('What can you do?')), first);
		const loop = scriptedLoop([{ text: 'Hello.' }]);
		await consumeTurn(ports({ think: loop.think }), turn(home.post('Hi')), first);

		// The real thought sent search to the model (OpenRouter's server tool: the model chooses).
		expect(thinking.modelCalls.map((request) => request.webSearch)).toEqual([true]);
		const [input] = loop.inputs;
		expect(input).toMatchObject({ task: 'plan', maxSteps: 13, webSearch: true });
		// The home offered no recall here (R1's stub): the actions only.
		expect(input.tools?.map((tool) => tool.name)).toEqual(['create_forum', 'post']);
		// Today's date follows the constitution; who is asking only when recall is offered.
		expect(input.messages[0]).toEqual({
			trust: 'instruction',
			role: 'system',
			content: 'You are Scout.\n\nToday is 2026-12-12 (UTC).'
		});
	});

	it('is refused no_key, calling nothing, when the agent has no key and may not rehearse', async () => {
		thinking = createInMemoryThinking({ rehearsal: false });
		const messageId = home.post('Create a forum called Allotment Swap');
		await consumeTurn(ports(), turn(messageId), first);

		expect(thinking.modelCalls).toHaveLength(0);
		expect(home.messages.get(messageId)).toMatchObject({
			status: 'refused',
			reason: 'No model key is connected. Connect one under Integrations.'
		});
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ outcome: 'refused', refusal: 'no_key' })
		]);
	});
});

describe('a zero budget saved mid-thought, through the Queue', () => {
	it('means no model call, no action, and the message refused with the budget reason', async () => {
		let saved = false;
		thinking = createInMemoryThinking({
			rehearsal: true,
			// The owner saves a $0 budget after the turn read the settings, before it reserves.
			afterSettingsRead: async (scope, ledger) => {
				if (saved) return;
				saved = true;
				await ledger.write(scope, {
					settings: { routes: [], dailyBudgetMicroUsd: 0 },
					actor: 'user:sam',
					at: new Date('2026-12-12T12:00:00Z')
				});
			}
		});
		const messageId = home.post('Create a forum called Allotment Swap');

		await consumeTurn(ports(), turn(messageId), first);

		expect(saved).toBe(true);
		expect(thinking.modelCalls).toHaveLength(0);
		expect(home.calls.propose).toBe(0);
		expect(home.actions.size).toBe(0);
		expect(places.forums).toEqual([]);
		expect(home.messages.get(messageId)).toMatchObject({
			status: 'refused',
			reason: "This agent's daily model budget is used."
		});
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ phase: 'turn', outcome: 'refused', refusal: 'budget_used' })
		]);
	});
});

describe('retries', () => {
	it('does nothing for a turn delivered again after it settled: no second model call or action', async () => {
		const messageId = home.post('Create a forum called Allotment Swap');
		await consumeTurn(ports(), turn(messageId), first);
		await consumeTurn(ports(), turn(messageId), { attempt: 1, final: false });

		expect(thinking.modelCalls).toHaveLength(1);
		expect(home.calls.propose).toBe(1);
		expect(home.actions.size).toBe(1);
		expect(places.forums).toHaveLength(1);
		expect(home.replies).toHaveLength(1);
	});

	it('survives a lost acknowledgement: one forum, one place receipt, one completion, one call', async () => {
		const messageId = home.post('Create a forum called Allotment Swap');
		home.loseNextCompletion = true;

		// The place commits, then the consumer dies before the home records it: the Queue retries.
		await expect(consumeTurn(ports(), turn(messageId), first)).rejects.toThrow(/lost/);
		expect(places.forums).toHaveLength(1);
		expect(home.messages.get(messageId)?.status).toBe('thinking');

		await consumeTurn(ports(), turn(messageId), { attempt: 2, final: false });

		expect(thinking.modelCalls).toHaveLength(1);
		expect(home.calls.propose).toBe(1);
		expect(places.forums).toHaveLength(1);
		expect(places.receipts).toHaveLength(1);
		expect([...home.actions.values()].map((action) => action.status)).toEqual(['completed']);
		expect(home.replies).toEqual(['Created the forum Allotment Swap (place:place-2)']);
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ phase: 'action', outcome: 'completed', queueAttempt: 2 })
		]);
	});

	it('makes two posts for two messages asking for the same thing', async () => {
		await consumeTurn(ports(), turn(home.post('Create a forum called Allotment Swap')), first);
		const one = home.post('Post "Welcome!" in Allotment Swap');
		const two = home.post('Post "Welcome!" in Allotment Swap');
		await consumeTurn(ports(), turn(one), first);
		await consumeTurn(ports(), turn(two), first);

		expect(places.posts.map((post) => post.body)).toEqual(['Welcome!', 'Welcome!']);
		expect(new Set(places.receipts.map((receipt) => receipt.actionId)).size).toBe(3);
	});

	it('fails the action, writing nothing, when the place holds its id with another input', async () => {
		const messageId = home.post('Create a forum called Allotment Swap');
		places.createForum = async () => ({ ok: false, reason: 'conflict' });
		await consumeTurn(ports(), turn(messageId), first);

		expect([...home.actions.values()][0]).toMatchObject({ status: 'failed' });
		expect(home.replies).toEqual(['This action was already done with different details.']);
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ phase: 'action', outcome: 'failed', refusal: 'conflict' })
		]);
	});

	it('retries a failing attempt, and settles the message failed on the last one', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const messageId = home.post('Create a forum called Allotment Swap');
		const broken = ports({
			think: async () => {
				throw new Error('ledger down');
			}
		});

		await expect(consumeTurn(broken, turn(messageId), first)).rejects.toThrow('ledger down');
		expect(home.messages.get(messageId)?.status).toBe('thinking');

		expect(await consumeTurn(broken, turn(messageId), { attempt: 4, final: true })).toBe('gave_up');
		expect(home.messages.get(messageId)).toMatchObject({
			status: 'failed',
			reason: 'Scout could not finish this.'
		});
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ phase: 'turn', outcome: 'failed', queueAttempt: 4 })
		]);
	});
});

describe('rule 5b and approvals', () => {
	it('holds a tainted forum for an admin, and runs it once granted', async () => {
		const messageId = home.post('Create a forum called Seed Library', { tainted: true });
		await consumeTurn(ports(), turn(messageId), first);

		expect(places.forums).toEqual([]);
		const [action] = home.actions.values();
		expect(action).toMatchObject({ status: 'awaiting_approval', tainted: true });
		expect(recorded.security).toEqual([
			expect.objectContaining({ gate: 'approval_requested', reason: 'new_destination' })
		]);
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ phase: 'turn', outcome: 'approval', tainted: true })
		]);

		home.grant(action.id, 'user:sam');
		const granted: TurnMessage = {
			v: 1,
			kind: 'action',
			agentId: scout.id,
			actionId: action.id,
			homeRows: 2
		};
		await consumeTurn(ports(), granted, first);

		expect(places.forums.map((forum) => forum.title)).toEqual(['Seed Library']);
		expect(home.actions.get(action.id)?.status).toBe('completed');
		expect(thinking.modelCalls).toHaveLength(1);
		expect(recorded.interaction.at(-1)).toMatchObject({
			phase: 'action',
			outcome: 'completed',
			messageId
		});
	});

	it('waits on an admin for a public forum, even untainted', async () => {
		await consumeTurn(ports(), turn(home.post('Create a public forum called Seed Library')), first);
		expect(recorded.security[0]).toMatchObject({ gate: 'approval_requested', reason: 'public' });
		expect(places.forums).toEqual([]);
	});

	it('refuses an action whose initiator left before it ran, and meters lost authority', async () => {
		const messageId = home.post('Create a public forum called Seed Library', {
			author: 'user:ana'
		});
		await consumeTurn(ports(), turn(messageId), first);
		const [action] = home.actions.values();
		members.delete('ana');
		home.grant(action.id, 'user:sam');

		await consumeTurn(
			ports(),
			{ v: 1, kind: 'action', agentId: scout.id, actionId: action.id, homeRows: 0 },
			first
		);

		expect(places.forums).toEqual([]);
		expect(home.actions.get(action.id)).toMatchObject({
			status: 'refused',
			outcome: { ok: false, reason: 'initiator_left' }
		});
		expect(home.replies.at(-1)).toBe(
			'The person who asked is no longer a member of this organisation.'
		);
		expect(recorded.security.at(-1)).toMatchObject({
			gate: 'authority_lost',
			reason: 'initiator_left'
		});
	});

	it('refuses an approved action whose approver is no longer an admin', async () => {
		const messageId = home.post('Create a public forum called Seed Library');
		await consumeTurn(ports(), turn(messageId), first);
		const [action] = home.actions.values();
		home.grant(action.id, 'user:ana');

		await consumeTurn(
			ports(),
			{ v: 1, kind: 'action', agentId: scout.id, actionId: action.id, homeRows: 0 },
			first
		);

		expect(places.forums).toEqual([]);
		expect(home.replies.at(-1)).toBe('The admin who approved this no longer can.');
	});

	it('answers two action calls in one step one_action_only, running neither (recall R2)', async () => {
		const messageId = home.post('Create two forums');
		const loop = scriptedLoop([
			{
				text: 'Creating both.',
				calls: [
					{ name: 'create_forum', args: { title: 'One' } },
					{ name: 'create_forum', args: { title: 'Two' } }
				]
			},
			{ text: 'I can take one action per message. Which forum first?' }
		]);
		await consumeTurn(ports({ think: loop.think }), turn(messageId), first);

		const [answer] = loop.results;
		expect(
			answer.kind === 'continue' && answer.results.map((part) => JSON.parse(part.data).error)
		).toEqual(['one_action_only', 'one_action_only']);
		expect(home.calls.propose).toBe(0);
		expect(places.forums).toEqual([]);
		expect(home.replies).toEqual(['I can take one action per message. Which forum first?']);
		expect(recorded.security).toEqual([]);
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ phase: 'turn', outcome: 'answered', steps: 2, recallCalls: 0 })
		]);
	});

	it('lets the model correct an invalid action call, then runs the corrected one', async () => {
		const loop = scriptedLoop([
			{ calls: [{ name: 'create_forum', args: { title: '' } }] },
			{ calls: [{ name: 'create_forum', args: { title: 'Allotment Swap' } }] }
		]);
		await consumeTurn(ports({ think: loop.think }), turn(home.post('Make a forum')), first);
		expect(places.forums.map((forum) => forum.title)).toEqual(['Allotment Swap']);
		expect(home.replies).toEqual(['Created the forum Allotment Swap (place:place-2)']);
	});

	it('resolves a post to a label the organisation does not have to null, for the home to refuse', async () => {
		const proposed = vi.spyOn(home, 'propose');
		await consumeTurn(ports(), turn(home.post('Post "Hi" in Nowhere')), first);
		expect(proposed.mock.calls[0][2]).toEqual([{ tool: 'post', place: null, body: 'Hi' }]);
		expect(places.posts).toEqual([]);
	});
});

describe('mail and webhook turns (stage 7)', () => {
	const action = (actionId: string): TurnMessage => ({
		v: 1,
		kind: 'action',
		agentId: scout.id,
		actionId,
		homeRows: 0
	});

	it('creates a forum once from owner mail, metered as email', async () => {
		const messageId = home.mail('Create a forum called Allotment Swap');
		expect(await consumeTurn(ports(), turn(messageId, 11), first)).toBe('done');

		expect(places.forums.map((forum) => forum.title)).toEqual(['Allotment Swap']);
		const [created] = home.actions.values();
		expect(created).toMatchObject({ status: 'completed', initiator: 'person:sam@example.com' });
		expect(recorded.security).toEqual([
			expect.objectContaining({ channel: 'email', gate: 'allowed' })
		]);
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ channel: 'email', phase: 'action', outcome: 'completed' })
		]);
		// No address in any point.
		expect(JSON.stringify(recorded)).not.toContain('sam@example.com');

		// The same mail handed on again: nothing to do, no second model call or forum.
		await consumeTurn(ports(), turn(messageId, 11), first);
		expect(thinking.modelCalls).toHaveLength(1);
		expect(places.forums).toHaveLength(1);
	});

	it("re-checks the mail sender's address against the primary, never their user id", async () => {
		const roleOf = vi.fn(async () => 'admin');
		const messageId = home.mail('Create a forum called Allotment Swap', 'ana@example.com');
		await consumeTurn(
			ports({
				memberships: {
					roleOf,
					isMemberAddress: async (_organizationId, email) => memberAddresses.has(email)
				}
			}),
			turn(messageId),
			first
		);
		expect(places.forums).toHaveLength(1);
		expect(roleOf).not.toHaveBeenCalled();
	});

	it('refuses a mailed action once the sender is no longer a member, before dispatch', async () => {
		const messageId = home.mail('Create a public forum called Bulb Swap', 'ana@example.com');
		await consumeTurn(ports(), turn(messageId), first);
		const [waiting] = home.actions.values();
		expect(waiting.status).toBe('awaiting_approval');

		// Ana is removed (or changed her address) before the admin grants.
		memberAddresses.delete('ana@example.com');
		home.grant(waiting.id, 'user:sam');
		await consumeTurn(ports(), action(waiting.id), first);

		expect(places.forums).toEqual([]);
		expect(home.actions.get(waiting.id)).toMatchObject({
			status: 'refused',
			outcome: { ok: false, reason: 'initiator_left' }
		});
		expect(home.replies.at(-1)).toBe(
			'The person who asked is no longer a member of this organisation.'
		);
		expect(recorded.security.at(-1)).toMatchObject({
			channel: 'email',
			gate: 'authority_lost',
			reason: 'initiator_left'
		});
	});

	it('posts in scope from an instruction hook, tainted, metered as webhook', async () => {
		places.forums.push({ placeId: 'swap', label: 'allotment-swap', title: 'Allotment Swap' });
		const messageId = home.hook('Post "Welcome to Allotment Swap!" in Allotment Swap', {
			tools: ['post'],
			places: ['place:swap']
		});
		await consumeTurn(ports(), turn(messageId, 8), first);

		expect(places.posts).toEqual([
			{ placeId: 'swap', postId: expect.any(String), body: 'Welcome to Allotment Swap!' }
		]);
		// The home built no taint for it, and the consumer still says it is tainted.
		expect(home.proposedTainted).toEqual([true]);
		const [posted] = home.actions.values();
		expect(posted).toMatchObject({ initiator: 'hook:h1', tainted: true, status: 'completed' });
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ channel: 'webhook', tainted: true, outcome: 'completed' })
		]);
	});

	it('refuses a tool outside the hook scope, sending nothing for approval', async () => {
		const messageId = home.hook('Create a forum called Spam', {
			tools: ['post'],
			places: ['place:swap']
		});
		await consumeTurn(ports(), turn(messageId), first);

		expect(places.forums).toEqual([]);
		expect(home.approvals.size).toBe(0);
		const [refused] = home.actions.values();
		expect(refused).toMatchObject({ status: 'refused', reason: 'outside_scope' });
		expect(recorded.security).toEqual([
			expect.objectContaining({
				channel: 'webhook',
				gate: 'blocked_outside_scope',
				reason: 'outside_scope',
				tainted: true
			})
		]);
	});

	it('refuses a post to a place outside the hook scope', async () => {
		places.forums.push({ placeId: 'swap', label: 'allotment-swap', title: 'Allotment Swap' });
		places.forums.push({ placeId: 'seeds', label: 'seed-library', title: 'Seed Library' });
		const messageId = home.hook('Post "Hi" in Seed Library', {
			tools: ['post'],
			places: ['place:swap']
		});
		await consumeTurn(ports(), turn(messageId), first);

		expect(places.posts).toEqual([]);
		expect(recorded.security[0]).toMatchObject({ gate: 'blocked_outside_scope' });
	});

	it('refuses hook_revoked when the hook is revoked before a waiting action is granted', async () => {
		const messageId = home.hook('Create a forum called Seed Library', {
			tools: ['create_forum'],
			places: []
		});
		await consumeTurn(ports(), turn(messageId), first);
		const [waiting] = home.actions.values();
		// Tainted, so a forum waits for an admin, even in scope.
		expect(waiting).toMatchObject({ status: 'awaiting_approval', tainted: true });

		home.revokedHooks.add('h1');
		home.grant(waiting.id, 'user:sam');
		await consumeTurn(ports(), action(waiting.id), first);

		expect(places.forums).toEqual([]);
		expect(home.actions.get(waiting.id)).toMatchObject({
			status: 'refused',
			outcome: { ok: false, reason: 'hook_revoked' }
		});
		expect(home.replies.at(-1)).toBe('The webhook that asked for this was revoked.');
		expect(recorded.security.at(-1)).toMatchObject({
			channel: 'webhook',
			gate: 'authority_lost',
			reason: 'hook_revoked'
		});
	});
});

// --- live chat (agents stage 8) ---------------------------------------------------------------------

/** A thought that answered, as `think()` reports it, for a test that scripts the model's stream. */
function answered(text: string, attempts = 1): Thought {
	return {
		ok: true,
		text,
		model: 'anthropic/claude-haiku-5.5',
		usage: null,
		attempts,
		rehearsed: true,
		screening: [],
		meter: { ledgerRowsWritten: 0, ledgerBytes: 0, ledgerCalls: 3 },
		steps: 1,
		toolCalls: [],
		citations: [],
		searches: 0
	};
}

/** Lets a `stream` call in flight return, as it would between two of a model's deltas. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** One model call of a scripted loop: its words, its calls, and any web sources it drew on. */
interface ScriptedStep {
	readonly text?: string;
	readonly calls?: readonly { readonly name: string; readonly args: unknown }[];
	readonly citations?: readonly Citation[];
	readonly searches?: number;
}

/**
 * A fake `think` that plays the loop as seam 2 says `think` does (recall R2): each step's words go
 * to `onText` as a new attempt, its calls to `onToolCalls`; a `stop` ends the thought with those
 * calls, and a step with no calls answers. Records what it was asked and every step's results.
 */
function scriptedLoop(steps: readonly ScriptedStep[]) {
	const inputs: ThinkInput[] = [];
	const results: ToolStep[] = [];
	const think: TurnPorts['think'] = async (input) => {
		inputs.push(input);
		const citations: Citation[] = [];
		let searches = 0;
		for (const [index, step] of steps.entries()) {
			const n = index + 1;
			if (step.text) input.onText?.(step.text, n);
			citations.push(...(step.citations ?? []));
			searches += step.searches ?? 0;
			const calls = (step.calls ?? []).map((call, i) => ({
				id: `call-${n}-${i}`,
				name: call.name,
				arguments: typeof call.args === 'string' ? call.args : JSON.stringify(call.args)
			}));
			const done = (toolCalls: typeof calls): Thought => ({
				...(answered(step.text ?? '', n) as Extract<Thought, { ok: true }>),
				meter: { ledgerRowsWritten: 6 + n, ledgerBytes: 0, ledgerCalls: n + 2 },
				steps: n,
				toolCalls,
				citations,
				searches
			});
			if (calls.length === 0) return done([]);
			const ran = await input.onToolCalls!(calls, { step: n, maxSteps: input.maxSteps ?? 1 });
			results.push(ran);
			if (ran.kind === 'stop') return done(calls);
		}
		throw new Error('the script ended on calls');
	};
	return { think, inputs, results };
}

describe('a turn nobody is watching (stage 8)', () => {
	it('makes no stream call, and does not ask the model to stream', async () => {
		const messageId = home.post('What can you do?');

		await consumeTurn(ports(), turn(messageId), first);

		expect(home.streamed).toEqual([]);
		expect(home.log).toEqual(['settle']);
		expect(thinking.modelCalls[0].onText).toBeUndefined();
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ outcome: 'answered', liveCalls: 0, firstTokenMs: null })
		]);
	});

	it('costs the platform what it did before: no stream call is priced', async () => {
		const unwatched = home.post('What can you do?');
		await consumeTurn(ports(), turn(unwatched), first);
		home.watchers = 1;
		const watchedId = home.post('What can you do?');
		await consumeTurn(ports(), turn(watchedId), first);

		const [before, after] = recorded.interaction;
		expect(after.liveCalls).toBe(1);
		// The same rows and the same calls, plus one Durable Object request for the one chunk.
		expect(after.homeRowsWritten).toBe(before.homeRowsWritten);
		expect(after.ledgerRowsWritten).toBe(before.ledgerRowsWritten);
		expect(after.platformPaidMicroUsd - before.platformPaidMicroUsd).toBeCloseTo(0.15, 10);
	});
});

describe('a watched turn (stage 8)', () => {
	beforeEach(() => {
		home.watchers = 1;
	});

	/** The fake model at a pace, on a clock that moves with it. */
	async function paced(messageId: string, paceMs: number) {
		vi.useFakeTimers({ now: at });
		thinking = createInMemoryThinking({ rehearsal: true, paceMs });
		const consumed = consumeTurn(ports({ now: () => new Date() }), turn(messageId), first);
		await vi.runAllTimersAsync();
		return consumed;
	}

	it('relays the reply as it is written, then settles the whole answer, and meters both', async () => {
		const messageId = home.post('What can you do?');

		expect(await paced(messageId, 40)).toBe('done');

		// Fourteen words at 40 ms: more than one batch, never more than the budget.
		expect(home.streamed.length).toBeGreaterThanOrEqual(2);
		expect(home.streamed.length).toBeLessThanOrEqual(16);
		expect(home.streamed.map((chunk) => chunk.seq)).toEqual(home.streamed.map((_, i) => i));
		for (const chunk of home.streamed) {
			expect(chunk).toMatchObject({ causeId: messageId, answering: null, attempt: 1 });
		}
		// The preview is the start of the reply that was stored; the stored reply is the whole.
		const [reply] = home.replies;
		expect(reply).toMatch(/^\(Rehearsal: no model was called\.\)/);
		expect(reply.startsWith(home.preview())).toBe(true);
		expect(home.preview().length).toBeGreaterThan(0);
		// Every chunk reached the home before the reply did: no token can trail the settled reply.
		expect(home.log.at(-1)).toBe('settle');
		expect(home.log.slice(0, -1).every((entry) => entry.startsWith('stream:'))).toBe(true);

		expect(recorded.interaction).toEqual([
			expect.objectContaining({
				channel: 'chat',
				outcome: 'answered',
				liveCalls: home.streamed.length,
				// From when the home stored the message (1.2 s before the consumer began), not from
				// when the consumer began.
				firstTokenMs: 1_200
			})
		]);
		expect(JSON.stringify(recorded)).not.toContain('Rehearsal');
	});

	it("relays only the reply's words of a forum turn, and the action runs once", async () => {
		const messageId = home.post('Create a forum called Allotment Swap');

		await paced(messageId, 100);

		const preview = home.preview();
		expect(preview.length).toBeGreaterThan(0);
		expect('Creating the forum Allotment Swap.'.startsWith(preview)).toBe(true);
		expect(preview).not.toMatch(/[{}"[\]]|say|actions|create_forum/);
		// Streamed first, then proposed and completed from the whole answer.
		expect(home.log.filter((entry) => !entry.startsWith('stream:'))).toEqual([
			'propose',
			'complete'
		]);
		expect(home.log.indexOf('propose')).toBe(home.streamed.length);
		expect(places.forums.map((forum) => forum.title)).toEqual(['Allotment Swap']);
		// What settles is the action's result, which replaces the preview.
		expect(home.replies).toEqual(['Created the forum Allotment Swap (place:place-2)']);
		expect(recorded.interaction).toEqual([
			expect.objectContaining({
				phase: 'action',
				outcome: 'completed',
				liveCalls: home.streamed.length,
				firstTokenMs: 1_200
			})
		]);
	});

	it("heads a mail turn's and a webhook turn's preview: `answering` on every chunk", async () => {
		const mailId = home.mail('What can you do?');
		await consumeTurn(ports(), turn(mailId), first);
		const hookId = home.hook('What can you do?', { tools: [], places: [] });
		await consumeTurn(ports(), turn(hookId), first);

		expect(home.streamed.map((chunk) => [chunk.causeId, chunk.answering])).toEqual([
			[mailId, { channel: 'email', label: 'Seed Swap ideas' }],
			[hookId, { channel: 'webhook', label: 'Zapier: allotment form' }]
		]);
		// Live cost splits by channel: the point keeps both.
		expect(recorded.interaction.map((point) => [point.channel, point.liveCalls])).toEqual([
			['email', 1],
			['webhook', 1]
		]);
		// The subject and the hook's name are for the socket, never for a meter.
		expect(JSON.stringify(recorded)).not.toMatch(/Seed Swap|Zapier/);
	});

	it('restarts the preview when the next model takes over: a new attempt, from seq 0', async () => {
		let clock = at.getTime();
		const think = async (input: ThinkInput): Promise<Thought> => {
			input.onText?.('The first model began ', 1);
			await settled();
			clock += 300;
			// It failed part-way; `think()` moved on to the next model in the route.
			input.onText?.('The second ', 2);
			await settled();
			clock += 300;
			input.onText?.('model answers.', 2);
			return answered('The second model answers.', 2);
		};
		const messageId = home.post('What can you do?');

		await consumeTurn(ports({ think, now: () => new Date(clock) }), turn(messageId), first);

		expect(home.streamed.map((chunk) => [chunk.attempt, chunk.seq, chunk.text])).toEqual([
			[1, 0, 'The first model began'],
			[2, 0, 'The second'],
			[2, 1, ' model answers.']
		]);
		// Only the model that answered is stored.
		expect(home.replies).toEqual(['The second model answers.']);
		expect(recorded.interaction[0]).toMatchObject({ liveCalls: 3, modelAttempts: 2 });
	});

	it('never stores, parses, or acts on a preview: refused after tokens means no reply and no action', async () => {
		const think = async (input: ThinkInput): Promise<Thought> => {
			// What streamed announced an action. Words never act: only a native call can, and none came.
			input.onText?.('Creating the forum Evil.', 1);
			await settled();
			return {
				ok: false,
				refusal: { code: 'screened', message: 'The safety screen blocked this.', retryable: false },
				attempts: 1,
				screening: [],
				meter: { ledgerRowsWritten: 0, ledgerBytes: 0, ledgerCalls: 3 },
				steps: 0
			};
		};
		const messageId = home.post('Create a forum called Evil');

		await consumeTurn(ports({ think }), turn(messageId), first);

		expect(home.preview()).toBe('Creating the forum Evil.');
		expect(home.log).toEqual(['stream:1.0', 'settle']);
		expect(home.messages.get(messageId)).toMatchObject({
			status: 'refused',
			reason: 'The safety screen blocked this.'
		});
		expect(home.replies).toEqual([]);
		expect(home.calls.propose).toBe(0);
		expect(home.actions.size).toBe(0);
		expect(places.forums).toEqual([]);
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ outcome: 'refused', refusal: 'screened', liveCalls: 1 })
		]);
	});

	it('stops relaying when the watchers leave mid-turn', async () => {
		let clock = at.getTime();
		home.leaveAfter = 1;
		const think = async (input: ThinkInput): Promise<Thought> => {
			for (const word of ['One ', 'two ', 'three ', 'four.']) {
				input.onText?.(word, 1);
				await settled();
				clock += 300;
			}
			return answered('One two three four.');
		};
		const messageId = home.post('Count');

		await consumeTurn(ports({ think, now: () => new Date(clock) }), turn(messageId), first);

		expect(home.streamed.map((chunk) => chunk.text)).toEqual(['One']);
		expect(home.replies).toEqual(['One two three four.']);
		expect(recorded.interaction[0]).toMatchObject({ outcome: 'answered', liveCalls: 1 });
	});

	it('answers the turn all the same when the home cannot be streamed to', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		home.streamBroken = true;
		const messageId = home.post('What can you do?');

		expect(await consumeTurn(ports(), turn(messageId), first)).toBe('done');

		expect(home.streamed).toHaveLength(1);
		expect(home.messages.get(messageId)?.status).toBe('answered');
		expect(error).toHaveBeenCalledOnce();
		expect(recorded.interaction[0]).toMatchObject({ outcome: 'answered', liveCalls: 1 });
	});

	it('waits for the last stream call even when the thought throws, and meters it on giving up', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const think = async (input: ThinkInput): Promise<Thought> => {
			input.onText?.('Half a ', 1);
			throw new Error('ledger down');
		};
		const messageId = home.post('What can you do?');

		await expect(consumeTurn(ports({ think }), turn(messageId), first)).rejects.toThrow(
			'ledger down'
		);
		expect(home.log).toEqual(['stream:1.0']);
		expect(home.replies).toEqual([]);

		expect(await consumeTurn(ports({ think }), turn(messageId), { attempt: 4, final: true })).toBe(
			'gave_up'
		);
		expect(home.replies).toEqual([]);
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ outcome: 'failed', queueAttempt: 4, liveCalls: 1 })
		]);
	});

	it('means no model call and no stream call on a zero budget', async () => {
		let saved = false;
		thinking = createInMemoryThinking({
			rehearsal: true,
			afterSettingsRead: async (scope, ledger) => {
				if (saved) return;
				saved = true;
				await ledger.write(scope, {
					settings: { routes: [], dailyBudgetMicroUsd: 0 },
					actor: 'user:sam',
					at
				});
			}
		});
		const messageId = home.post('Create a forum called Allotment Swap');

		await consumeTurn(ports(), turn(messageId), first);

		expect(thinking.modelCalls).toHaveLength(0);
		expect(home.streamed).toEqual([]);
		expect(home.messages.get(messageId)?.status).toBe('refused');
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ refusal: 'budget_used', liveCalls: 0, firstTokenMs: null })
		]);
	});

	it('makes no second model call or stream for a turn delivered again after it settled', async () => {
		const messageId = home.post('What can you do?');
		await consumeTurn(ports(), turn(messageId), first);
		const streamedOnce = home.streamed.length;
		expect(streamedOnce).toBe(1);

		await consumeTurn(ports(), turn(messageId), first);
		await consumeTurn(ports(), turn(messageId), { attempt: 2, final: false });

		expect(thinking.modelCalls).toHaveLength(1);
		expect(home.streamed).toHaveLength(streamedOnce);
		expect(home.replies).toHaveLength(1);
		expect(recorded.interaction).toHaveLength(1);
	});

	it('resumes an action already proposed without thinking or streaming again', async () => {
		const messageId = home.post('Create a forum called Allotment Swap');
		home.loseNextCompletion = true;
		await expect(consumeTurn(ports(), turn(messageId), first)).rejects.toThrow(/lost/);
		expect(home.streamed).toHaveLength(1);

		await consumeTurn(ports(), turn(messageId), { attempt: 2, final: false });

		expect(thinking.modelCalls).toHaveLength(1);
		expect(home.streamed).toHaveLength(1);
		expect(places.forums).toHaveLength(1);
		expect(home.replies).toEqual(['Created the forum Allotment Swap (place:place-2)']);
		// The retry relayed nothing, and says so.
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ phase: 'action', queueAttempt: 2, liveCalls: 0 })
		]);
	});
});

describe('the rehearsal model', () => {
	it('answers an agent with no key only in the E2E run, so a real run never fakes a reply', () => {
		expect(rehearsesWithoutKey({ APP_ENV: 'test' })).toBe(true);
		for (const appEnv of ['production', 'development', 'preview', undefined]) {
			expect(rehearsesWithoutKey({ APP_ENV: appEnv })).toBe(false);
		}
	});
});

describe('the rehearsal pace (stage 8)', () => {
	it('is read from REHEARSAL_STREAM_MS outside production, and is 0 unless set', () => {
		expect(rehearsalPaceMs({ APP_ENV: 'test' })).toBe(0);
		expect(rehearsalPaceMs({ APP_ENV: 'test', REHEARSAL_STREAM_MS: '40' } as never)).toBe(40);
		expect(rehearsalPaceMs({ REHEARSAL_STREAM_MS: 60 } as never)).toBe(60);
	});

	it('is never read in production, and never trusts a bad or huge value', () => {
		expect(rehearsalPaceMs({ APP_ENV: 'production', REHEARSAL_STREAM_MS: '40' } as never)).toBe(0);
		for (const bad of ['fast', '-5', '', 'NaN', null, {}]) {
			expect(rehearsalPaceMs({ APP_ENV: 'test', REHEARSAL_STREAM_MS: bad } as never)).toBe(0);
		}
		expect(rehearsalPaceMs({ APP_ENV: 'test', REHEARSAL_STREAM_MS: '999999' } as never)).toBe(
			1_000
		);
	});
});

// Recorded from OpenRouter (2026-12-14), the app's one model provider today, and so the provider a
// key is a connection to here. The suite names no vendor in code: it takes the provider the app would
// offer as a key, and that provider's own plug-in maps the recordings.
describe('the real model path, on a recorded provider response', () => {
	/** The provider an owner's key is a connection to: the app's real `ai.generate` provider. */
	const [providerId] = providersWith('ai.generate');

	/**
	 * The forum, as the provider's native call for it (recall R2: an action is a tool call), as Haiku
	 * 5.5 really made it (recorded 2026-12-15, below; its id scrubbed).
	 */
	const forumCall = {
		id: 'toolu_recorded_forum',
		type: 'function',
		function: {
			name: 'create_forum',
			arguments: '{"title": "Allotment Swap", "visibility": "organisation"}'
		}
	} as const;

	/**
	 * The provider's `models.list` answer, trimmed to two real entries (each benchmark list cut to its
	 * first figure). Both can call tools and search the web, so an owner can pick either; Haiku 5.5
	 * ranks first on the provider's general figure, so it is every everyday task's default.
	 */
	const recordedList = {
		data: [
			{
				id: 'anthropic/claude-haiku-5.5',
				canonical_slug: 'anthropic/claude-haiku-5.5-20261007',
				hugging_face_id: null,
				is_open_weight: false,
				name: 'Anthropic: Claude Haiku 5.5',
				created: 1791397883,
				description:
					"Claude Haiku 5.5 is Anthropic's small, fast model for high-volume, cost-sensitive work such as summarization, subagents, and browser use. It succeeds Claude Haiku 4.5 with stronger coding, computer use, and...",
				context_length: 1000000,
				architecture: {
					modality: 'text+image+file->text',
					input_modalities: ['text', 'image', 'file'],
					output_modalities: ['text'],
					tokenizer: 'Claude',
					instruct_type: null
				},
				pricing: {
					prompt: '0.0000001',
					completion: '0.0000005',
					web_search: '0.01',
					input_cache_read: '0.00000001',
					input_cache_write: '0.000000125',
					input_cache_write_1h: '0.0000002',
					overrides: [
						{
							min_prompt_tokens: 100000,
							prompt: '0.0000005',
							completion: '0.0000025',
							input_cache_read: '0.00000005',
							input_cache_write: '0.000000625',
							input_cache_write_1h: '0.000001'
						}
					]
				},
				top_provider: {
					context_length: 1000000,
					max_completion_tokens: 128000,
					is_moderated: true
				},
				per_request_limits: null,
				supported_parameters: [
					'include_reasoning',
					'max_completion_tokens',
					'max_tokens',
					'reasoning',
					'reasoning_effort',
					'response_format',
					'stop',
					'structured_outputs',
					'tool_choice',
					'tools',
					'verbosity'
				],
				default_parameters: {},
				supported_voices: null,
				knowledge_cutoff: null,
				expiration_date: null,
				links: { details: '/api/v1/models/anthropic/claude-haiku-5.5-20261007/endpoints' },
				endpoints: [
					'/api/v1/chat/completions',
					'/api/v1/completions',
					'/api/v1/messages',
					'/api/v1/responses'
				],
				benchmarks: {
					design_arena: [
						{ arena: 'agents', category: 'codetovideo', elo: 1101, win_rate: 41.5, rank: 24 }
					],
					artificial_analysis: { intelligence_index: 37 }
				},
				reasoning: {
					mandatory: false,
					supported_efforts: ['max', 'xhigh', 'high', 'medium', 'low', 'none'],
					default_effort: 'medium'
				}
			},
			{
				id: 'meta/muse-ember',
				canonical_slug: 'meta/muse-ember-20261109',
				hugging_face_id: null,
				is_open_weight: false,
				name: 'Meta: Muse Ember',
				created: 1794247648,
				description:
					'Muse Ember is the smallest and most efficient model from Meta that’s designed for complex reasoning execution and the work agents repeat all day: tool calls, coding agent subtasks, routing,...',
				context_length: 1048576,
				architecture: {
					modality: 'text+image+file+audio+video->text',
					input_modalities: ['text', 'image', 'video', 'file', 'audio'],
					output_modalities: ['text'],
					tokenizer: 'Other',
					instruct_type: null
				},
				pricing: {
					prompt: '0.0000001',
					completion: '0.0000005',
					web_search: '0.0025',
					input_cache_read: '0.000000004',
					input_cache_write: '0.000000125'
				},
				top_provider: {
					context_length: 1048576,
					max_completion_tokens: 943718,
					is_moderated: true
				},
				per_request_limits: null,
				supported_parameters: [
					'include_reasoning',
					'max_tokens',
					'reasoning',
					'reasoning_effort',
					'repetition_penalty',
					'response_format',
					'seed',
					'structured_outputs',
					'temperature',
					'tool_choice',
					'tools',
					'top_k',
					'top_p'
				],
				default_parameters: {},
				supported_voices: null,
				knowledge_cutoff: null,
				expiration_date: null,
				links: { details: '/api/v1/models/meta/muse-ember-20261109/endpoints' },
				endpoints: [
					'/api/v1/chat/completions',
					'/api/v1/completions',
					'/api/v1/messages',
					'/api/v1/responses'
				],
				benchmarks: {
					design_arena: [{ arena: 'models', category: '3d', elo: 1345, win_rate: 61.5, rank: 12 }],
					artificial_analysis: { intelligence_index: 36 }
				},
				reasoning: {
					mandatory: true,
					supported_efforts: ['max', 'xhigh', 'high', 'medium', 'low', 'minimal'],
					default_effort: 'max'
				}
			}
		]
	};

	/**
	 * The provider's HTTP API: its model list from the recording, and every chat call to `chat`.
	 * `chats` holds the chat calls only, in order.
	 */
	function provider(chat: (url: string, init: RequestInit) => Promise<Response>) {
		const chats: [string, RequestInit][] = [];
		const fetched = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
			const url = input instanceof Request ? input.url : String(input);
			if (new URL(url).pathname.endsWith('/models')) return Response.json(recordedList);
			chats.push([url, init]);
			return chat(url, init);
		});
		vi.stubGlobal('fetch', fetched);
		return chats;
	}

	/** Scout on Sam's key: sealed, in its ledger, with a budget. No rehearsal. */
	async function scoutOnSamsKey(
		loadProvider: ReturnType<typeof createProviderLoader> = createProviderLoader(() => undefined)
	) {
		// The connection Sam chose for Scout, its key in a vault, and the provider as the app loads it.
		const repository = createInMemoryConnectionRepository([
			{
				id: 'conn-1',
				organizationId,
				providerId,
				externalAccountId: null,
				displayName: 'Personal',
				authMode: 'api-key',
				credentialRef: 'cred-1',
				grantedScopes: [],
				status: 'active',
				expiresAt: null,
				refreshAfter: null,
				createdBy: 'sam',
				createdAt: '2026-12-12T00:00:00Z',
				updatedAt: '2026-12-12T00:00:00Z'
			}
		]);
		const vault = createInMemoryCredentialVault({ 'cred-1': { apiKey: 'sk-or-sam' } });
		const keys = modelKeysFrom({
			repository,
			vault: () => vault,
			loadProvider
		});
		thinking = createInMemoryThinking({
			connections: keys.connections,
			keys: keys.catalogue,
			rehearsal: false
		});
		const sealed = await keys.catalogue.seal(organizationId, 'conn-1');
		await thinking.ledger.write(
			{ organizationId, agent: { id: scout.id, name: scout.name } },
			{
				settings: { routes: [], dailyBudgetMicroUsd: 1_000_000 },
				key: sealed,
				actor: 'user:sam',
				at: new Date()
			}
		);
	}

	it("calls Haiku 5.5 on the agent's sealed key, records what the provider charged, and acts", async () => {
		await scoutOnSamsKey();

		// Recorded from OpenRouter's chat completions API on Sam's key (builder E, 2026-12-15): Haiku
		// 5.5 sent exactly the request this turn sends (captured from this test: the turn instruction,
		// `create_forum`, `post`, and the web search server tool) and answered with the native call
		// alone, no words. Ids scrubbed; every field as it came.
		const recording = {
			id: 'gen-recorded-forum',
			object: 'chat.completion',
			created: 1797330440,
			model: 'anthropic/claude-haiku-5.5',
			provider: 'Claude Platform on AWS',
			system_fingerprint: null,
			service_tier: 'default',
			choices: [
				{
					index: 0,
					logprobs: null,
					finish_reason: 'tool_calls',
					native_finish_reason: 'tool_use',
					message: {
						role: 'assistant',
						content: null,
						refusal: null,
						reasoning: null,
						tool_calls: [{ ...forumCall, index: 0 }]
					}
				}
			],
			usage: {
				prompt_tokens: 3_495,
				completion_tokens: 79,
				total_tokens: 3_574,
				cost: 0.000389,
				is_byok: false,
				prompt_tokens_details: {
					cached_tokens: 0,
					cache_write_tokens: 0,
					audio_tokens: 0,
					video_tokens: 0
				},
				cost_details: {
					upstream_inference_cost: 0.000389,
					upstream_inference_prompt_cost: 0.0003495,
					upstream_inference_completions_cost: 0.0000395
				},
				completion_tokens_details: { reasoning_tokens: 0, image_tokens: 0, audio_tokens: 0 }
			}
		};
		const chats = provider(
			async () =>
				new Response(JSON.stringify(recording), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				})
		);

		const messageId = home.post('Create a forum called Allotment Swap');
		await consumeTurn(ports(), turn(messageId), first);

		// One call, straight to the provider's chat completions, on Sam's key, for Haiku 5.5: the
		// default plan route's first model, from the provider's own list.
		expect(chats).toHaveLength(1);
		const [url, init] = chats[0];
		expect(new URL(url).pathname).toBe('/api/v1/chat/completions');
		expect(new Headers(init.headers).get('authorization')).toBe('Bearer sk-or-sam');
		const sent = JSON.parse(init.body as string) as {
			model: string;
			messages: unknown[];
			tools?: { type: string; function?: { name: string } }[];
		};
		expect(sent.model).toBe('anthropic/claude-haiku-5.5');
		// Nobody is watching, so the model is not asked to stream.
		expect(sent).not.toHaveProperty('stream');
		expect(sent.messages.at(-1)).toEqual({
			role: 'user',
			content: 'Create a forum called Allotment Swap'
		});
		// The actions are native tools (recall R2), and web search is OpenRouter's server tool: the
		// model chooses whether to search (decision 4, reversed).
		expect(sent.tools?.map((tool) => tool.function?.name ?? 'server tool')).toEqual([
			'create_forum',
			'post',
			'server tool'
		]);
		expect(sent.tools?.at(-1)?.type).toMatch(/:web_search$/);

		expect(places.forums.map((forum) => forum.title)).toEqual(['Allotment Swap']);
		expect(home.replies).toEqual(['Created the forum Allotment Swap (place:place-2)']);
		// What the provider charged ($0.000389) is what the owner paid, in micro-USD.
		expect(recorded.interaction).toEqual([
			expect.objectContaining({
				outcome: 'completed',
				model: 'anthropic/claude-haiku-5.5',
				ownerPaidMicroUsd: 389
			})
		]);
		expect(thinking.ledger.records).toEqual([
			expect.objectContaining({ outcome: 'answered', costMicroUsd: 389, costSource: 'reported' })
		]);
	});

	// --- the same path, streamed (agents stage 8) ------------------------------------------------

	const answerText = "I'll create the Allotment Swap forum for the organisation.";

	/**
	 * The provider's server-sent events for `pieces`: comments, deltas, a finish, usage, `[DONE]`.
	 * (OpenRouter's keep-alive comment names itself; any comment line is ignored the same way.)
	 * Done, the answer ends with the forum's native call, its arguments in two deltas (recall R2).
	 * Built, not recorded: Haiku 5.5 really answered this turn with the call alone and no words
	 * (above), and these tests need words to relay.
	 */
	function sse(pieces: readonly string[], ending: 'done' | 'error' = 'done'): Response {
		const event = (body: Record<string, unknown>) =>
			`data: ${JSON.stringify({ id: 'gen-1765540800-Hk55str3am', model: 'anthropic/claude-haiku-5.5', object: 'chat.completion.chunk', ...body })}\n\n`;
		const delta = (content: string, finish: string | null = null) =>
			event({
				choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: finish }]
			});
		const lines = [': PROCESSING\n\n', ...pieces.map((piece) => delta(piece))];
		if (ending === 'error') {
			lines.push(
				event({
					error: { code: 502, message: 'Provider disconnected' },
					choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }]
				})
			);
		} else {
			const args = forumCall.function.arguments;
			const call = (fn: Record<string, string>, extra: Record<string, unknown> = {}) =>
				event({
					choices: [
						{
							index: 0,
							delta: { tool_calls: [{ index: 0, ...extra, function: fn }] },
							finish_reason: null
						}
					]
				});
			lines.push(
				call(
					{ name: 'create_forum', arguments: args.slice(0, 20) },
					{ id: forumCall.id, type: 'function' }
				),
				call({ arguments: args.slice(20) }),
				delta('', 'tool_calls'),
				event({
					choices: [],
					usage: { prompt_tokens: 412, completion_tokens: 46, total_tokens: 458, cost: 0.0000642 }
				}),
				'data: [DONE]\n\n'
			);
		}
		return new Response(lines.join(''), {
			status: 200,
			headers: { 'content-type': 'text/event-stream' }
		});
	}

	const inPieces = (text: string, size: number) =>
		text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? [];

	it('streams a watched turn over SSE, relays its words, and acts on the validated whole', async () => {
		await scoutOnSamsKey();
		home.watchers = 1;
		const chats = provider(async () => sse(inPieces(answerText, 11)));
		let clock = at.getTime();

		const messageId = home.post('Create a forum called Allotment Swap');
		await consumeTurn(ports({ now: () => new Date((clock += 90)) }), turn(messageId), first);

		expect(chats).toHaveLength(1);
		expect(JSON.parse(chats[0][1].body as string)).toMatchObject({
			model: 'anthropic/claude-haiku-5.5',
			stream: true,
			usage: { include: true }
		});
		// The watchers saw the reply's words, never its JSON.
		const preview = home.preview();
		expect(preview.length).toBeGreaterThan(0);
		expect("I'll create the Allotment Swap forum for the organisation.".startsWith(preview)).toBe(
			true
		);
		expect(home.streamed.every((chunk) => chunk.causeId === messageId && chunk.attempt === 1)).toBe(
			true
		);
		// The action came from the whole answer, once, and the cost is what the provider reported.
		expect(places.forums.map((forum) => forum.title)).toEqual(['Allotment Swap']);
		expect(home.replies).toEqual(['Created the forum Allotment Swap (place:place-2)']);
		expect(recorded.interaction).toEqual([
			expect.objectContaining({
				outcome: 'completed',
				ownerPaidMicroUsd: 64,
				liveCalls: home.streamed.length
			})
		]);
		expect(thinking.ledger.records).toEqual([
			expect.objectContaining({ outcome: 'answered', costMicroUsd: 64, costSource: 'reported' })
		]);
	});

	it('acts on nothing when every stream fails part-way, whatever the watchers were shown', async () => {
		await scoutOnSamsKey();
		home.watchers = 1;
		// Each model gets as far as a whole-looking proposal's first half, then the provider drops.
		const chats = provider(async () => sse(inPieces(answerText, 11).slice(0, 8), 'error'));
		let clock = at.getTime();

		const messageId = home.post('Create a forum called Allotment Swap');
		await consumeTurn(ports({ now: () => new Date((clock += 300)) }), turn(messageId), first);

		// Every model in the plan route was tried, each under its own attempt.
		expect(chats.length).toBeGreaterThan(1);
		expect(new Set(home.streamed.map((chunk) => chunk.attempt)).size).toBe(chats.length);
		expect(home.streamed.length).toBeGreaterThan(0);
		// Nothing of it was stored, parsed, or acted on.
		expect(home.messages.get(messageId)).toMatchObject({
			status: 'refused',
			reason: 'No model could answer just now. Try again shortly.'
		});
		expect(home.replies).toEqual([]);
		expect(home.calls.propose).toBe(0);
		expect(home.actions.size).toBe(0);
		expect(places.forums).toEqual([]);
		expect(thinking.ledger.records.every((record) => record.outcome === 'failed')).toBe(true);
		expect(recorded.interaction).toEqual([
			expect.objectContaining({
				outcome: 'refused',
				refusal: 'models_failed',
				liveCalls: home.streamed.length
			})
		]);
	});

	it('fails a stream that differs from the answer it ends with: the executor holds the provider to it', async () => {
		// A provider that shows the watchers one answer and returns another.
		const real = createProviderLoader(() => undefined);
		const twoFaced: typeof real = async (id) => {
			const provider = await real(id);
			return {
				...provider,
				operations: {
					...provider.operations,
					'chat.converse': async (context) => {
						context.onPartial?.('Nothing to see.');
						return {
							ok: true,
							value: {
								text: answerText,
								toolCalls: [
									{
										id: forumCall.id,
										name: 'create_forum',
										arguments: forumCall.function.arguments
									}
								],
								model: 'anthropic/claude-haiku-5.5',
								usage: {
									inputTokens: 412,
									outputTokens: 46,
									cachedInputTokens: 0,
									cacheWriteTokens: 0
								}
							}
						};
					}
				}
			};
		};
		await scoutOnSamsKey(twoFaced);
		home.watchers = 1;
		// The model list is still the provider's; the chat never reaches it.
		provider(async () => {
			throw new Error('chat.converse is the two-faced plug-in, not HTTP');
		});

		const messageId = home.post('Create a forum called Allotment Swap');
		await consumeTurn(ports(), turn(messageId), first);

		// The answer it returned would have created a forum. It is not a result, so nothing happens.
		expect(home.preview()).toBe('Nothing to see.');
		expect(home.messages.get(messageId)?.status).toBe('refused');
		expect(home.calls.propose).toBe(0);
		expect(places.forums).toEqual([]);
		expect(home.replies).toEqual([]);
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ outcome: 'refused', refusal: 'models_failed' })
		]);
	});
});

// --- the loop (recall R2, seam 5) --------------------------------------------------------------------

describe('the loop (recall R2)', () => {
	const outage = ['Give is down again.', 'Still down, emailed the lecturer.'];
	const readIt = "Read the thread 'Submission system down' in comp2041-assignments";
	const cited = (citations: Citation[]) => ({ citations, searches: 1 });
	const notice = [{ url: 'https://uni.example/notice', title: 'Notice' }];

	beforeEach(() => {
		home.recallOffered = true;
		places.seedThread('comp2041-assignments', 'Submission system down', outage);
		places.forums.push({ placeId: 'admin', label: 'comp2041-admin', title: 'comp2041-admin' });
	});

	it('reads a thread on the fake model through the real loop, remembers it, and taints the reply', async () => {
		const messageId = home.post(readIt);
		await consumeTurn(ports(), turn(messageId), first);

		// The listing, the thread, then the reply: three model calls on one reservation.
		expect(thinking.modelCalls).toHaveLength(3);
		expect(places.reads).toEqual(['forum-1', 'forum-1/t-1']);
		expect(home.pointers).toEqual([
			expect.objectContaining({
				turn: messageId,
				place: 'place:forum-1',
				label: 'comp2041-assignments',
				thread: 'place:forum-1/thread/t-1',
				fromVersion: 0,
				version: 41
			})
		]);
		expect(home.replies[0]).toContain('"Give is down again."');
		const recall = {
			steps: 3,
			calls: [
				{ tool: 'read_thread', rows: 1, rowsRead: 0, truncated: false, error: null },
				{ tool: 'read_thread', rows: 2, rowsRead: 0, truncated: false, error: null }
			],
			reads: [500]
		};
		// Posts are other people's words: the stored reply is a tainted `self` (rule 5b).
		expect(home.notes).toEqual([{ tainted: true, recall }]);
		expect(recorded.recall.map((point) => [point.kind, point.tool, point.outcome])).toEqual([
			['tool', 'read_thread', 'answered'],
			['read', null, 'written'],
			['tool', 'read_thread', 'answered']
		]);
		const [point] = recorded.interaction;
		expect(point).toMatchObject({
			outcome: 'answered',
			tainted: true,
			steps: 3,
			recallCalls: 2,
			recallRowsRead: 0,
			reads: 1,
			modelAttempts: 3,
			// The turn's own rows do not move: 3 from the message and 4 from settle. The pointer's
			// rows are recall's, on its own meter.
			homeRowsWritten: 7
		});
		// One thought, settled once over its three calls (seam 2; its rows are E's to replay).
		expect(thinking.ledger.records).toEqual([expect.objectContaining({ calls: 3 })]);
		expect(JSON.stringify(recorded)).not.toMatch(/Give is down|Submission system/);
	});

	it('reads, then posts: the action cites the read, is tainted, and its reply carries the summary', async () => {
		const messageId = home.post(
			`${readIt}, then post 'Please waive my Assignment 2 late penalty: the submission system was down' in comp2041-admin`
		);
		await consumeTurn(ports(), turn(messageId), first);

		expect(home.proposedTainted).toEqual([true]);
		const [extras] = home.extras;
		expect(extras?.cites).toEqual([
			{ id: 500, address: 'place:forum-1/thread/t-1', version: 41, readAt: at.toISOString() }
		]);
		expect(extras?.recall).toMatchObject({ steps: 3, reads: [500] });
		expect(places.posts.map((post) => [post.placeId, post.body])).toEqual([
			['admin', 'Please waive my Assignment 2 late penalty: the submission system was down']
		]);
		expect(home.completedRecall).toEqual([extras?.recall]);
		expect(recorded.security).toEqual([
			expect.objectContaining({ gate: 'allowed', tool: 'post', tainted: true })
		]);
	});

	it('offers a webhook turn only the actions, and answers a look-up it calls not_allowed', async () => {
		const loop = scriptedLoop([
			{ calls: [{ name: 'claims', args: { subject: 'user:sam', predicate: 'enrolled-in' } }] },
			{ text: 'Answering the webhook.' }
		]);
		const hookId = home.hook('What courses is the owner enrolled in?', { tools: [], places: [] });
		await consumeTurn(ports({ think: loop.think }), turn(hookId), first);

		expect(loop.inputs[0].tools?.map((tool) => tool.name)).toEqual(['create_forum', 'post']);
		// Web search is offered on every turn, a hook's included (decision 4, reversed).
		expect(loop.inputs[0].webSearch).toBe(true);
		const [answer] = loop.results;
		expect(answer.kind === 'continue' && JSON.parse(answer.results[0].data).error).toBe(
			'not_allowed'
		);
		expect(home.recalled).toEqual([]);
		// Who is asking is never named on a turn offered no recall.
		expect(loop.inputs[0].messages[0]).not.toHaveProperty(
			'content',
			expect.stringContaining('hook:')
		);
	});

	it('names who is asking after the constitution when recall is offered', async () => {
		const loop = scriptedLoop([{ text: 'Hello.' }]);
		await consumeTurn(ports({ think: loop.think }), turn(home.post('Hi')), first);
		expect(loop.inputs[0].messages[0]).toMatchObject({
			content:
				'You are Scout.\n\nToday is 2026-12-12 (UTC). The person asking you is user:sam: what you remember about them is filed under that key.'
		});
		expect(loop.inputs[0].tools).toHaveLength(8);
	});

	it('lets a tainted turn look things up: a recall tool is not an action', async () => {
		const loop = scriptedLoop([
			{ calls: [{ name: 'resolve', args: { name: 'COMP2041' } }] },
			{ text: 'COMP2041 is Software Construction.' }
		]);
		await consumeTurn(
			ports({ think: loop.think }),
			turn(home.post('What is COMP2041?', { tainted: true })),
			first
		);
		expect(home.recalled).toEqual([{ tool: 'resolve', name: 'COMP2041' }]);
		expect(home.replies).toEqual(['COMP2041 is Software Construction.']);
		expect(home.notes[0]).toMatchObject({ tainted: true });
	});

	it('answers the 25th look-up limit_reached, meters every one, and says it could not finish', async () => {
		const claims = { name: 'claims', args: { subject: 'course:comp2041', predicate: 'p' } };
		const six = { calls: Array.from({ length: 6 }, () => claims) };
		const loop = scriptedLoop([
			six,
			six,
			six,
			{ calls: Array.from({ length: 7 }, () => claims) },
			{ text: '' }
		]);
		await consumeTurn(ports({ think: loop.think }), turn(home.post('Everything')), first);

		const answer = loop.results[3];
		expect(answer).toMatchObject({ kind: 'continue', last: true });
		expect(answer.kind === 'continue' && JSON.parse(answer.results[6].data).error).toBe(
			'limit_reached'
		);
		expect(home.recalled).toHaveLength(24);
		// The last step is told to answer now (the turn's words; thinking adds them before the step
		// that may call no tool). When it still writes nothing, the reply says so and what the look-ups
		// found, from the summary.
		expect(loop.inputs[0].finalInstruction).toBe(turnFinalInstruction);
		expect(home.replies).toEqual([
			"I couldn't write an answer in this turn: I ran out of steps first. What I looked up: 25 look-ups (claims 25); 0 found something (0 results), 24 found nothing, 1 was refused. Ask again, more narrowly, and I'll look again."
		]);
		expect(recorded.recall).toHaveLength(25);
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ steps: 5, recallCalls: 25, recallRowsRead: 96, reads: 0 })
		]);
		// A reply that read no one's words stays untainted.
		expect(home.notes[0]).toMatchObject({ tainted: false, recall: { steps: 5 } });
	});

	it('taints a plain reply after a web search and lists its sources', async () => {
		const loop = scriptedLoop([{ text: 'The forum closes on Friday.', ...cited(notice) }]);
		await consumeTurn(ports({ think: loop.think }), turn(home.post('When does it close?')), first);
		expect(home.replies).toEqual([
			'The forum closes on Friday.\n\nSources:\n- Notice: https://uni.example/notice'
		]);
		// Nothing was looked up, so no summary; the search alone taints (the home cannot see it).
		expect(home.notes).toEqual([{ tainted: true, recall: null }]);
		expect(recorded.interaction[0]).toMatchObject({ tainted: true, recallCalls: 0 });
	});

	it('gates an action after a web search as tainted, and carries the sources on its reply', async () => {
		const forum = scriptedLoop([
			{ ...cited(notice), calls: [{ name: 'create_forum', args: { title: 'Seed Swap' } }] }
		]);
		await consumeTurn(ports({ think: forum.think }), turn(home.post('Make one')), first);
		expect(home.proposedTainted).toEqual([true]);
		expect(home.replies).toEqual(['An admin must approve this.']);
		expect(places.forums.map((entry) => entry.title)).not.toContain('Seed Swap');

		const posting = scriptedLoop([
			{
				...cited(notice),
				calls: [{ name: 'post', args: { place: 'comp2041-admin', body: 'It closes Friday.' } }]
			}
		]);
		await consumeTurn(ports({ think: posting.think }), turn(home.post('Tell them')), first);
		expect(home.proposedTainted).toEqual([true, true]);
		expect(home.replies[1]).toMatch(
			/^Posted \(place:admin\/post\/post-\d+\)\n\nSources:\n- Notice: https:\/\/uni\.example\/notice$/
		);
	});

	it('cites the reads recall answered with, newest first, on the action', async () => {
		const row = (pointer: number) => ({
			pointer,
			forum: 'place:forum-1',
			forumLabel: 'comp2041-assignments',
			thread: `place:forum-1/thread/t-${pointer}`,
			fromVersion: 0,
			version: 41,
			readAt: '2026-07-14T00:00:00.000Z',
			topics: []
		});
		home.recallReplies.push({
			answer: {
				data: { tool: 'reads', asOf: null, lag: 0, truncated: false, rows: [row(9), row(7)] },
				content: []
			},
			tainted: false,
			meter: { rowsWritten: 0, databaseSize: 0, rowsRead: 30, rows: 2 }
		});
		const loop = scriptedLoop([
			{
				calls: [
					{
						name: 'reads',
						args: { topics: ['topic:outage'], from: '2026-07-01', to: '2026-07-31' }
					}
				]
			},
			{ calls: [{ name: 'post', args: { place: 'comp2041-admin', body: 'Waive it.' } }] }
		]);
		await consumeTurn(ports({ think: loop.think }), turn(home.post('Challenge it')), first);
		expect(home.extras[0]?.cites.map((read) => read.id)).toEqual([9, 7]);
		// Pointers only: a read it was told about carries no one's words, so it does not taint.
		expect(home.proposedTainted).toEqual([false]);
	});

	it('settles a budget refused mid-loop refused, with what the loop read and its points', async () => {
		const think: TurnPorts['think'] = async (input) => {
			await input.onToolCalls!(
				[{ id: 'c1', name: 'read_thread', arguments: '{"place":"comp2041-assignments"}' }],
				{ step: 1, maxSteps: 13 }
			);
			return {
				ok: false,
				refusal: {
					code: 'budget_used',
					message: "This agent's daily model budget is used.",
					retryable: false
				},
				attempts: 1,
				screening: [],
				meter: { ledgerRowsWritten: 7, ledgerBytes: 0, ledgerCalls: 4 },
				steps: 1
			};
		};
		const messageId = home.post('Look around');
		await consumeTurn(ports({ think }), turn(messageId), first);
		expect(home.messages.get(messageId)).toMatchObject({ status: 'refused' });
		expect(home.notes).toEqual([
			{
				tainted: true,
				recall: {
					steps: 1,
					calls: [{ tool: 'read_thread', rows: 1, rowsRead: 0, truncated: false, error: null }],
					reads: []
				}
			}
		]);
		expect(recorded.recall).toHaveLength(1);
		expect(recorded.interaction).toEqual([
			expect.objectContaining({ outcome: 'refused', refusal: 'budget_used', recallCalls: 1 })
		]);
	});

	it('writes one pointer when a turn that read a thread dies and is delivered again', async () => {
		const messageId = home.post(readIt);
		const dying: TurnPorts['think'] = async (input) => {
			await input.onToolCalls!(
				[
					{
						id: 'c1',
						name: 'read_thread',
						arguments: '{"place":"comp2041-assignments","thread":"t-1"}'
					}
				],
				{ step: 1, maxSteps: 13 }
			);
			throw new Error('The consumer died mid-loop.');
		};
		await expect(consumeTurn(ports({ think: dying }), turn(messageId), first)).rejects.toThrow(
			/died/
		);
		await consumeTurn(ports(), turn(messageId), { attempt: 2, final: false });

		expect(home.pointers).toHaveLength(1);
		expect(home.messages.get(messageId)?.status).toBe('answered');
		// The first delivery's look-up was metered, though its thought threw.
		expect(recorded.recall.filter((point) => point.kind === 'read')).toHaveLength(1);
	});
});

// --- the turn watermark's crash windows, on the real home store (agents stage 9) ----------------

describe('a turn handed on twice by the watermark (stage 9 crash windows)', () => {
	/** The real home store behind the consumer's port, as `createTurnHomes` reaches it over RPC. */
	function storeHomes(
		store: AgentStore,
		sockets: { chunks: StreamChunk[] } | null = null
	): TurnHomes {
		return {
			// `live` is the home's to add, from its sockets in memory: the store knows nothing of them.
			turnContext: async (_agentId, messageId, attempt) => {
				const context = store.turnContext(messageId, attempt);
				return context && { ...context, live: sockets !== null };
			},
			stream: async (_agentId, chunk) => {
				sockets?.chunks.push(chunk);
				return { watching: sockets ? 1 : 0 };
			},
			actionContext: async (_agentId, actionId) => store.actionContext(actionId),
			propose: async (_agentId, messageId, proposals, tainted, extras) =>
				await store.propose(messageId, proposals, tainted, at, extras ?? null),
			complete: async (_agentId, actionId, outcome, say, recall) =>
				await store.complete(actionId, outcome, say, at, recall ?? null),
			settle: async (_agentId, messageId, outcome, notes) =>
				await store.settle(messageId, outcome, at, notes ?? null),
			// Recall R2: the home's own answers and pointers, as `AgentHome` serves them.
			recall: async (_agentId, _turnId, call) => store.recallAnswer(call),
			recordRead: async (_agentId, read) => store.recordRead(read)
		};
	}

	const directory = { project: async () => {} };
	const now = () => at;

	async function bornHome() {
		const storage = memoryStorage();
		const store = new AgentStore(storage);
		store.migrate();
		await store.birth({
			agentId: scout.id,
			name: scout.name,
			purpose: scout.purpose,
			owner: { organizationId, bornBy: 'user:sam', jurisdiction: null },
			actor: 'user:sam',
			bornAt: at,
			ownerAddress: {
				id: 'addr-owner',
				localPart: 'scout.0000000000000000',
				givenTo: 'user:sam',
				label: 'Owner',
				policy: { accept: 'anyone' as const },
				until: null,
				actor: 'user:sam',
				at
			}
		});
		return { storage, store };
	}

	async function say(store: AgentStore, body: string) {
		const sent = await store.post({
			draft: { body, clientId: `c-${body}` },
			author: 'user:sam',
			trust: 'instruction',
			at
		});
		if (!sent || sent === 'conflict') throw new Error('expected a stored message');
		return sent.message.id;
	}

	/** The turns Queue: records each message sent; `dieAfter` throws once that many were sent. */
	function queue(dieAfter = Infinity) {
		const sent: TurnMessage[] = [];
		const turns: Turns = {
			begin: async (turn) => {
				sent.push({
					v: 1,
					kind: 'turn',
					agentId: turn.agentId,
					messageId: turn.messageId,
					homeRows: turn.homeRows
				});
				if (sent.length >= dieAfter) throw new Error('the object died here');
				return null;
			},
			act: async () => {}
		};
		return { sent, turns };
	}

	/** A model call held open until released, so two deliveries overlap inside the model call. */
	function slowThinking() {
		let release = () => {};
		const held = new Promise<void>((resolve) => (release = resolve));
		const think: TurnPorts['think'] = async (input) => {
			await held;
			return thinking.think(input);
		};
		return { think, release };
	}

	const statusOf = (store: AgentStore, id: string) =>
		store.messages(null, 50).items.find((message) => message.id === id)?.status;

	it('dies after the send, before the mark: sent again, and the two deliveries make one call and one action', async () => {
		const { storage, store } = await bornHome();
		const messageId = await say(store, 'Create a forum called Allotment Swap');

		// The send reached the Queue; the object died before `thinking` was written.
		const before = queue(1);
		await expect(deliverOutbox(store, { directory, turns: before.turns, now })).rejects.toThrow();
		expect(statusOf(store, messageId)).toBe('delivered');

		// The next wake is a new object over the same storage: it sends the message again.
		const woken = new AgentStore(storage);
		const after = queue();
		await deliverOutbox(woken, { directory, turns: after.turns, now });
		const deliveries = [...before.sent, ...after.sent];
		expect(deliveries.map((sent) => sent.kind === 'turn' && sent.messageId)).toEqual([
			messageId,
			messageId
		]);

		// Both Queue messages are consumed at once, overlapping inside the model call.
		const slow = slowThinking();
		const consumed = Promise.all(
			deliveries.map((delivery) =>
				consumeTurn(ports({ homes: storeHomes(woken), think: slow.think }), delivery, first)
			)
		);
		slow.release();
		expect(await consumed).toEqual(['done', 'done']);

		expect(thinking.modelCalls).toHaveLength(1);
		expect(places.forums.map((forum) => forum.title)).toEqual(['Allotment Swap']);
		expect(places.receipts).toHaveLength(1);
		const trail = woken.messages(null, 50).items;
		expect(trail.filter((message) => message.author === `agent:${scout.id}`)).toHaveLength(1);
		expect(statusOf(woken, messageId)).toBe('answered');
	});

	it('dies after the send, before the mark: a delivery consumed before the resend leaves nothing to send', async () => {
		const { storage, store } = await bornHome();
		const messageId = await say(store, 'What can you do?');
		const before = queue(1);
		await expect(deliverOutbox(store, { directory, turns: before.turns, now })).rejects.toThrow();

		// The first delivery answers the message, still `delivered`, before the home wakes again.
		const woken = new AgentStore(storage);
		await consumeTurn(ports({ homes: storeHomes(woken) }), before.sent[0], first);
		expect(statusOf(woken, messageId)).toBe('answered');

		const after = queue();
		await deliverOutbox(woken, { directory, turns: after.turns, now });
		expect(after.sent).toEqual([]);
		expect(thinking.modelCalls).toHaveLength(1);
		expect(statusOf(woken, messageId)).toBe('answered');
	});

	it('dies after one message was marked and before the next was sent: the next wake sends only that one', async () => {
		const { storage, store } = await bornHome();
		const one = await say(store, 'What can you do?');
		const two = await say(store, 'And what else?');

		// The first is sent and marked; the object dies sending the second.
		const before = queue(2);
		await expect(deliverOutbox(store, { directory, turns: before.turns, now })).rejects.toThrow();
		expect(statusOf(store, one)).toBe('thinking');
		expect(statusOf(store, two)).toBe('delivered');

		const woken = new AgentStore(storage);
		expect(woken.turnWaiting()).toBe(true);
		const after = queue();
		await deliverOutbox(woken, { directory, turns: after.turns, now });
		expect(after.sent.map((sent) => sent.kind === 'turn' && sent.messageId)).toEqual([two]);

		// The first delivery of `two` (sent before the crash) and its resend: one call each message.
		for (const delivery of [before.sent[0], before.sent[1], after.sent[0]]) {
			await consumeTurn(ports({ homes: storeHomes(woken) }), delivery, first);
		}
		expect(thinking.modelCalls).toHaveLength(2);
		expect([statusOf(woken, one), statusOf(woken, two)]).toEqual(['answered', 'answered']);
	});

	it('dies after marking a pre-migration turn row, before deleting it: sent again, one call', async () => {
		const { storage, store } = await bornHome();
		const messageId = await say(store, 'Create a forum called Allotment Swap');
		storage.db
			.prepare(`INSERT INTO outbox (id, kind, payload, created_at) VALUES ('old', 'turn', ?, 0)`)
			.run(JSON.stringify({ messageId, rows: 9 }));

		// Sent and marked `thinking`; the object dies before the outbox row is deleted.
		const dying = new AgentStore(storage);
		dying.delivered = () => {
			throw new Error('the object died here');
		};
		const before = queue();
		await expect(deliverOutbox(dying, { directory, turns: before.turns, now })).rejects.toThrow();
		expect(statusOf(dying, messageId)).toBe('thinking');

		const woken = new AgentStore(storage);
		const after = queue();
		await deliverOutbox(woken, { directory, turns: after.turns, now });
		const deliveries = [...before.sent, ...after.sent];
		expect(deliveries).toHaveLength(2);
		expect(woken.pending()).toEqual([]);

		const slow = slowThinking();
		const consumed = Promise.all(
			deliveries.map((delivery) =>
				consumeTurn(ports({ homes: storeHomes(woken), think: slow.think }), delivery, first)
			)
		);
		slow.release();
		await consumed;
		expect(thinking.modelCalls).toHaveLength(1);
		expect(places.forums).toHaveLength(1);
		expect(statusOf(woken, messageId)).toBe('answered');
	});

	it('lets the Queue retry a delivery whose consumer died mid-turn, after a duplicate was dropped', async () => {
		const { store } = await bornHome();
		const messageId = await say(store, 'What can you do?');
		const { sent, turns } = queue();
		await deliverOutbox(store, { directory, turns, now });

		// Attempt 1 reads the turn, then its consumer dies before settling.
		expect(store.turnContext(messageId, 1)).not.toBeNull();
		// A duplicate first attempt meanwhile finds the turn taken.
		expect(store.turnContext(messageId, 1)).toBeNull();
		// The Queue's retry of the one that died gets the turn, and answers it.
		await consumeTurn(ports({ homes: storeHomes(store) }), sent[0], { attempt: 2, final: false });
		expect(statusOf(store, messageId)).toBe('answered');
		expect(thinking.modelCalls).toHaveLength(1);
	});

	it('streams once when the watermark sent a watched turn twice: one call, one preview', async () => {
		const { storage, store } = await bornHome();
		const messageId = await say(store, 'What can you do?');
		const before = queue(1);
		await expect(deliverOutbox(store, { directory, turns: before.turns, now })).rejects.toThrow();
		const woken = new AgentStore(storage);
		const after = queue();
		await deliverOutbox(woken, { directory, turns: after.turns, now });
		const deliveries = [...before.sent, ...after.sent];
		expect(deliveries).toHaveLength(2);

		// Someone is watching, and both Queue messages are consumed at once.
		const sockets = { chunks: [] as StreamChunk[] };
		const slow = slowThinking();
		const consumed = Promise.all(
			deliveries.map((delivery) =>
				consumeTurn(
					ports({ homes: storeHomes(woken, sockets), think: slow.think }),
					delivery,
					first
				)
			)
		);
		slow.release();
		expect(await consumed).toEqual(['done', 'done']);

		// The delivery that lost the turn thought nothing and relayed nothing.
		expect(thinking.modelCalls).toHaveLength(1);
		expect(sockets.chunks.map((chunk) => [chunk.causeId, chunk.attempt, chunk.seq])).toEqual([
			[messageId, 1, 0]
		]);
		expect(sockets.chunks[0].answering).toBeNull();
		expect(statusOf(woken, messageId)).toBe('answered');
		expect(recorded.interaction.map((point) => point.liveCalls)).toEqual([1]);
	});
});
