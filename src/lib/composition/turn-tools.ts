// The turn's tool executor (recall R2, `features/agents/recall/docs/r2-contracts.md`, seam 5;
// workstream C). `turns.ts` hands `onToolCalls` to `think` and, when the thought returns, reads what
// the run gathered: the one action it stopped on, whether anything it read was outside content, the
// reads the action cites, the recall summary for the reply, and the meter points.
//
// Per step, in the calls' order: an action call that is the step's only one and valid stops the
// loop (its sibling calls are not run); two action calls are each answered `one_action_only`, and a
// lone invalid one `invalid_arguments`; every other call counts against `turnToolRules.recallCalls`
// (24 a turn, invalid ones too) and `recallCallsPerStep` (6 in one step), and past either is answered
// `limit_reached`; recall tools and `read_thread` when `context.recall.offered` is false are
// `not_allowed`; a recall call is `homes.recall`; `read_thread` reads through `places`, remembers the
// read (when recall is on), and taints. The step answers `{ kind: 'continue', results, last }`,
// `last` once the 24 calls are spent, so the next model call must answer in text.
//
// Nothing here writes a meter or a row of the turn's own: the points are handed back for `turns.ts`
// to write, and recall's rows (a read pointer's) are recall's, never the turn's 31 and 40.

import {
	actionToolNames,
	readToolCall,
	recallToolNames,
	turnToolRules,
	quoteOf,
	type CitedRead,
	type ContentPiece,
	type Quote,
	type Proposal,
	type ToolAnswer,
	type ToolCallReading,
	type ToolData,
	type ThreadPost,
	type ToolError,
	type TurnContext,
	type TurnRecall,
	type TurnToolCall,
	type TurnToolName
} from '$lib/modules/agents/server';
import type { Post } from '$lib/modules/places/client';
import type { StepInfo, ToolCall, ToolResultPart, ToolStep } from '$lib/modules/thinking/server';
import type { RecallOutcome, RecallPoint } from './meters';
import type { TurnPorts } from './turns';

export interface TurnToolRun {
	/** For `ThinkInput.onToolCalls`. */
	onToolCalls(calls: readonly ToolCall[], step: StepInfo): Promise<ToolStep>;
	/** The action the loop stopped on, if any. */
	readonly proposal: Proposal | null;
	/** Anything the run read was outside content: a content piece, or a thread. */
	readonly tainted: boolean;
	/** Pointers written this turn, then pointers `reads` or `cause` returned, newest first, ≤ 8. */
	readonly cites: readonly CitedRead[];
	readonly summary: TurnRecall;
	/** For the meters: one per recall call and per pointer written. */
	readonly points: readonly RecallPoint[];
}

type SummaryCall = TurnRecall['calls'][number];
type Named = SummaryCall['tool'];

const toolNames: readonly string[] = [...recallToolNames, 'read_thread', ...actionToolNames];
const isAction = (name: string) => (actionToolNames as readonly string[]).includes(name);
/** A name the agent has, or null: a name the model made up is never repeated anywhere. */
const known = (name: string): TurnToolName | null =>
	toolNames.includes(name) ? (name as TurnToolName) : null;

/** A forum label or a thread title: a member's words, quoted as a piece on one line, bounded. */
const titleMax = 120;
function line(text: string, max = titleMax): string {
	const flat = text
		// eslint-disable-next-line no-control-regex
		.replace(/[\u0000-\u001f\u007f]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** sha-256 of the posts read (ids, sequences, bodies), hex, first 32 characters. */
async function hashOf(posts: readonly Post[]): Promise<string> {
	const read = JSON.stringify(posts.map((post) => [post.postId, post.seq, post.body]));
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(read));
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('')
		.slice(0, 32);
}

const iso = (at: Date | string) => new Date(at).toISOString();

const failure = (tool: TurnToolName | null, error: ToolError, message: string): ToolAnswer => ({
	data: { tool, error, message },
	content: []
});

/** What a recall answer returned that an action may cite: `reads` rows and `cause`'s reads. */
function pointersIn(data: ToolData): CitedRead[] {
	if ('error' in data) return [];
	const rows = data.tool === 'reads' ? data.rows : data.tool === 'cause' ? data.reads : [];
	return rows.map((row) => ({
		id: row.pointer,
		address: row.thread,
		version: row.version,
		readAt: row.readAt
	}));
}

/** Rows an answer returned, and whether it said it was cut. */
function shapeOf(data: ToolData): { rows: number; truncated: boolean } {
	if ('error' in data) return { rows: 0, truncated: false };
	if (data.tool === 'read_thread') {
		return 'posts' in data
			? { rows: data.posts.length, truncated: data.more }
			: { rows: data.threads.length, truncated: data.cursor !== null };
	}
	if (data.tool === 'cause') return { rows: 1 + data.reads.length, truncated: data.truncated };
	return { rows: data.rows.length, truncated: data.truncated };
}

export function createTurnToolRun(input: {
	readonly ports: Pick<TurnPorts, 'homes' | 'places' | 'now'>;
	readonly context: TurnContext;
}): TurnToolRun {
	const { homes, places, now } = input.ports;
	const { context } = input;
	const agentId = context.agent.id;
	const organizationId = context.agent.organizationId;
	const turnId = context.message.id;

	let used = 0;
	let steps = 0;
	let proposal: Proposal | null = null;
	let tainted = false;
	/** In the order written; cited newest first. */
	const written: CitedRead[] = [];
	const returned: CitedRead[] = [];
	const calls: SummaryCall[] = [];
	const points: RecallPoint[] = [];

	function record(
		tool: Named | null,
		answer: ToolAnswer,
		read: { rowsRead: number; rowsWritten?: number }
	): void {
		const { data } = answer;
		const error = 'error' in data ? data.error : null;
		const { rows, truncated } = shapeOf(data);
		if (tool) calls.push({ tool, rows, rowsRead: read.rowsRead, truncated, error });
		const outcome: RecallOutcome =
			error === 'limit_reached'
				? 'limit'
				: error !== null
					? 'invalid'
					: read.rowsRead > turnToolRules.rowsReadTrigger
						? 'over_trigger'
						: truncated
							? 'truncated'
							: 'answered';
		points.push({
			agentId,
			kind: 'tool',
			outcome,
			reason: error,
			model: null,
			items: rows,
			claims: 0,
			nodes: 0,
			rowsWritten: 0,
			rowsRead: read.rowsRead,
			microUsd: 0,
			lagMs: 0,
			dropped: 0,
			tool: tool ?? 'unknown'
		});
	}

	async function readThread(
		call: Extract<TurnToolCall, { tool: 'read_thread' }>
	): Promise<ToolAnswer> {
		const placeId = await places.resolve(organizationId, call.place);
		if (!placeId) {
			return failure('read_thread', 'not_found', 'Your organisation has no forum by that name.');
		}
		const forum = `place:${placeId}`;
		const reader = { organizationId, agentId, placeId };
		// Rule 5d: every word a member wrote (the forum's label, a thread's title, a post) is a
		// content piece, screened and spotlighted, never text in `data`. Piece sources name the
		// forum by its key, so no member's words reach a marker either.
		const pieces: ContentPiece[] = [];
		const theirs = (text: string, label: string, by: string, max = titleMax): Quote =>
			quoteOf({ trust: 'content', by, label }, line(text, max), pieces, max);
		const labelOf = (label: string | null): Quote | null =>
			label === null ? null : theirs(label, `label of ${forum}`, 'place');

		if (call.thread === null) {
			const listed = await places.listThreads({
				...reader,
				cursor: call.cursor,
				limit: turnToolRules.rows
			});
			if (!listed.ok) return failure('read_thread', 'not_found', 'That forum cannot be read.');
			tainted = true;
			const forumLabel = labelOf(listed.value.label);
			return {
				data: {
					tool: 'read_thread',
					forum,
					forumLabel,
					threads: listed.value.threads.map((thread) => ({
						id: thread.threadId,
						title: theirs(
							thread.title,
							`thread title by ${thread.author} in ${forum}`,
							thread.author
						),
						by: thread.author,
						lastPostAt: iso(thread.lastPostAt),
						posts: thread.postCount
					})),
					cursor: listed.value.cursor
				},
				content: pieces
			};
		}

		// A thread named by its address is the same thread: `place:<id>/thread/<id>`.
		const threadId = call.thread.startsWith(`${forum}/thread/`)
			? call.thread.slice(`${forum}/thread/`.length)
			: call.thread;
		const opened = await places.readThread({
			...reader,
			threadId,
			after: call.after,
			limit: turnToolRules.postsPerRead
		});
		if (!opened.ok) {
			return failure(
				'read_thread',
				'not_found',
				"That forum has no such thread. List the forum's threads (read_thread with only place) and take the id from the listing."
			);
		}
		tainted = true;
		const { label, thread } = opened.value;
		const forumLabel = labelOf(label);
		const title = theirs(
			thread.title,
			`thread title by ${thread.author} in ${forum}`,
			thread.author
		);
		// Every post is someone else's words: a content piece. At most `readTextMax` characters in
		// all; the post that crosses it is cut (`…`), the rest are left for `after`, and `more` says so.
		const read: Post[] = [];
		const posts: ThreadPost[] = [];
		let room = turnToolRules.readTextMax;
		let more = opened.value.more;
		for (const post of opened.value.posts) {
			if (room <= 0) {
				more = true;
				break;
			}
			const source = {
				trust: 'content' as const,
				by: post.author,
				label: `post by ${post.author} in ${forum}`
			};
			const text = quoteOf(source, post.body, pieces, room);
			if (post.body.length > room) more = true;
			room -= Math.min(room, post.body.length);
			read.push(post);
			posts.push({ seq: post.seq, by: post.author, at: iso(post.createdAt), text });
		}
		const fromVersion = call.after ?? 0;
		const version = read.at(-1)?.seq ?? fromVersion;

		let pointer: number | null = null;
		if (context.recall.on && read.length > 0) {
			const recorded = await homes.recordRead(agentId, {
				turn: turnId,
				place: forum,
				label,
				thread: `${forum}/thread/${thread.threadId}`,
				fromVersion,
				version,
				hash: await hashOf(read),
				topics: call.topics,
				at: now()
			});
			if (recorded) {
				const view = recorded.pointer;
				pointer = view.id;
				written.push({
					id: view.id,
					address: view.address,
					version: view.version,
					readAt: view.readAt
				});
				if (recorded.written) {
					points.push({
						agentId,
						kind: 'read',
						outcome: 'written',
						reason: null,
						model: null,
						items: read.length,
						claims: 0,
						nodes: 0,
						rowsWritten: recorded.meter.rowsWritten,
						rowsRead: 0,
						microUsd: 0,
						lagMs: 0,
						dropped: 0,
						tool: null
					});
				}
			}
		}

		return {
			data: {
				tool: 'read_thread',
				forum,
				forumLabel,
				thread: { id: thread.threadId, title },
				fromVersion,
				version,
				posts,
				more,
				pointer
			},
			content: pieces
		};
	}

	/** One call that is not an action: counted, checked, and run. */
	async function lookUp(
		call: ToolCall,
		reading: ToolCallReading,
		inStep: number
	): Promise<ToolAnswer> {
		used++;
		const tool = known(call.name);
		const named = tool && !isAction(tool) ? (tool as Named) : null;
		let answer: ToolAnswer;
		let rowsRead = 0;
		if (used > turnToolRules.recallCalls) {
			answer = failure(
				tool,
				'limit_reached',
				`You have used this turn's ${turnToolRules.recallCalls} look-ups. Answer with what you have.`
			);
		} else if (inStep > turnToolRules.recallCallsPerStep) {
			answer = failure(
				tool,
				'limit_reached',
				`At most ${turnToolRules.recallCallsPerStep} look-ups at once. Ask again in your next step if you still need it.`
			);
		} else if (!reading.ok) {
			answer = failure(
				reading.error === 'unknown_tool' ? null : tool,
				reading.error,
				reading.message
			);
		} else if (!context.recall.offered) {
			answer = failure(tool, 'not_allowed', 'You cannot look things up in this turn.');
		} else if (reading.call.tool === 'read_thread') {
			answer = await readThread(reading.call);
		} else if (reading.call.tool === 'action') {
			// Unreachable: an action call never reaches here. Answered, never thrown.
			answer = failure(tool, 'invalid_arguments', 'That is an action, not a look-up.');
		} else {
			const reply = await homes.recall(agentId, turnId, reading.call);
			if (!reply) {
				answer = failure(tool, 'not_found', 'Your memory could not be reached.');
			} else {
				answer = reply.answer;
				rowsRead = reply.meter.rowsRead;
				if (reply.tainted || answer.content.length > 0) tainted = true;
				returned.push(...pointersIn(answer.data));
			}
		}
		record(named, answer, { rowsRead });
		return answer;
	}

	function citedNewestFirst(): CitedRead[] {
		const seen = new Set<number>();
		return [...written]
			.reverse()
			.concat(returned)
			.filter((read) => {
				if (seen.has(read.id)) return false;
				seen.add(read.id);
				return true;
			});
	}

	return {
		async onToolCalls(toolCalls, step) {
			steps = Math.max(steps, step.step);
			const readings = toolCalls.map((call) => readToolCall(call));
			const actions = toolCalls.flatMap((call, index) => (isAction(call.name) ? [index] : []));
			if (actions.length === 1) {
				const reading = readings[actions[0]];
				if (reading.ok && reading.call.tool === 'action') {
					proposal = reading.call.proposal;
					return { kind: 'stop' };
				}
			}

			const results: ToolResultPart[] = [];
			let inStep = 0;
			for (const [index, call] of toolCalls.entries()) {
				const reading = readings[index];
				const answer = actions.includes(index)
					? actions.length > 1
						? failure(
								known(call.name),
								'one_action_only',
								'One action per message: call only one of create_forum and post.'
							)
						: failure(
								known(call.name),
								'invalid_arguments',
								reading.ok ? 'Those are not the arguments.' : reading.message
							)
					: await lookUp(call, reading, ++inStep);
				results.push({
					trust: 'tool',
					callId: call.id,
					name: known(call.name) ?? 'unknown',
					data: JSON.stringify(answer.data),
					content: answer.content
				});
			}
			return used >= turnToolRules.recallCalls
				? { kind: 'continue', results, last: true }
				: { kind: 'continue', results };
		},
		get proposal() {
			return proposal;
		},
		get tainted() {
			return tainted;
		},
		get cites() {
			return citedNewestFirst().slice(0, turnToolRules.citesPerAction);
		},
		get summary() {
			return {
				steps,
				calls: [...calls],
				reads: citedNewestFirst()
					.slice(0, turnToolRules.recallReads)
					.map((read) => read.id)
			};
		},
		get points() {
			return [...points];
		}
	};
}
