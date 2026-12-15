import type { AgentRef } from '../domain/agent';
import { InvalidThoughtError } from '../domain/errors';
import {
	costOf,
	estimateInputTokens,
	fitReasoning,
	noTokens,
	type Citation,
	type ModelId,
	type ModelProfile,
	type TokenUsage,
	type ToolCall,
	type ToolChoice,
	type ToolDefinition
} from '../domain/model';
import type { MicroUsd } from '../domain/money';
import {
	checkPrompt,
	pieceKey,
	spotlight,
	type ContentPart,
	type InstructionPart,
	type PromptPart,
	type ScreenedPart,
	type Screening,
	type ToolResultPart
} from '../domain/prompt';
import { refusal, type Refusal } from '../domain/refusal';
import { chainFor, type AgentKey, type StoredSettings } from '../domain/routing';
import { isTaskKind, profileOf, type TaskKind } from '../domain/task';
import type { CostSource, UsageRecord } from '../domain/usage';
import type { ModelAnswer, ModelFailure } from '../ports/model-gateway';
import type { LedgerMeter, Settlement } from '../ports/usage-ledger';
import type { ThinkingDependencies } from './dependencies';
import { listOf } from './model-list';

export interface ThinkInput {
	readonly organizationId: string;
	/**
	 * The agent the thinking is for. Required: every thought is paid from an agent's budget and
	 * recorded in its ledger. There is no thinking that belongs to no agent.
	 */
	readonly agent: AgentRef;
	readonly task: TaskKind;
	/** The prompt, each part tagged with its trust (see `domain/prompt.ts` and ADR 0005). */
	readonly messages: readonly PromptPart[];
	/** What asked for the thinking, e.g. the chat message being answered. Recorded with the cost. */
	readonly causeId?: string | null;
	/**
	 * Which parts to screen for prompt injection before the call: `content` (the default) screens
	 * every content part; `all` screens instructions too.
	 */
	readonly screen?: 'content' | 'all';
	readonly signal?: AbortSignal;
	/**
	 * Streams the answer as it arrives (agents stage 8). `attempt` counts the models tried in this
	 * thought, from 1: a fallback to the next model is a new attempt, and whatever an earlier one
	 * streamed must be discarded. The text is provisional until the thought returns `ok`; only
	 * `Thought.text` is the answer. A listener that throws is ignored.
	 */
	readonly onText?: (delta: string, attempt: number) => void;
	/**
	 * Tools the model may call (recall R2). With tools, a thought is a loop of model calls on one
	 * reservation (`plan.md`, "R2", and `r2-contracts.md`, seam 2). Without, it is one call, as before.
	 */
	readonly tools?: readonly ToolDefinition[];
	/** Runs a step's tool calls. Required with `tools`. Throwing ends the thought (after settling). */
	readonly onToolCalls?: (calls: readonly ToolCall[], step: StepInfo) => Promise<ToolStep>;
	/** Model calls that may answer, 1–`thinkRules.maxSteps`. Default 1. */
	readonly maxSteps?: number;
	/** The share of the daily cap this thought may reach, (0, 1]; default 1. The backlog asks 0.5. */
	readonly budgetShare?: number;
	/**
	 * Offer native web search on every step; the model decides whether to search (recall R2,
	 * decision 4). Its cost is reserved (`searchRules`) and recorded like any other.
	 */
	readonly webSearch?: boolean;
	/**
	 * The caller's words before a step that may call no tool, once tools have been called (the last
	 * step, or the step after the caller said its results were the last): an `instruction` in the
	 * `user` role, after the tools' answers. Models given no tools often answer that step with
	 * nothing or a note of what they would do next; the caller says what an answer must hold.
	 */
	readonly finalInstruction?: string;
}

/** Which step of a thought's loop a tool call came from (recall R2). */
export interface StepInfo {
	/** 1-based. */
	readonly step: number;
	readonly maxSteps: number;
}

/** What the caller did with a step's tool calls (recall R2). */
export type ToolStep =
	/** One result per call, in the calls' order. `last`: the next step may call no tool. */
	| {
			readonly kind: 'continue';
			readonly results: readonly ToolResultPart[];
			readonly last?: boolean;
	  }
	/** The caller has what it needs (an action): the thought ends with this step's calls. */
	| { readonly kind: 'stop' };

/**
 * What the thought cost the agent's ledger, summed over every attempt (agents stage 6 meters):
 * rows written by each reserve and settle, and the ledger's size after the last.
 */
export interface ThoughtMeter {
	readonly ledgerRowsWritten: number;
	readonly ledgerBytes: number;
	/**
	 * Ledger requests made: settings reads, reserves, extends, settles (recall R2). The turn's meter
	 * takes it from here instead of deriving it from `attempts`.
	 */
	readonly ledgerCalls: number;
}

export type Thought = (
	| {
			readonly ok: true;
			readonly text: string;
			readonly model: ModelId;
			/** The record of the call that answered. Null only if the ledger could not record it. */
			readonly usage: UsageRecord | null;
			/** Models tried, including the one that answered. */
			readonly attempts: number;
			/**
			 * Answered without a key, by the rehearsal gateway (outside production only). Nobody paid for
			 * it, whatever the usage record prices its tokens at.
			 */
			readonly rehearsed: boolean;
			/** What the screen said about each screened part, for the caller to record. */
			readonly screening: readonly ScreenedPart[];
			/** The last step's calls (recall R2); [] when it answered in text. */
			readonly toolCalls: readonly ToolCall[];
			/**
			 * Every web source any step's answer drew on, by first appearance, one per url (recall R2,
			 * decision 4). Not empty: the thought read the web, so the turn is tainted.
			 */
			readonly citations: readonly Citation[];
			/** Web searches its calls reported, summed; 0 when none reported any. */
			readonly searches: number;
	  }
	| {
			readonly ok: false;
			readonly refusal: Refusal;
			readonly attempts: number;
			readonly screening: readonly ScreenedPart[];
	  }
) & {
	readonly meter: ThoughtMeter;
	/** Model calls that answered (recall R2): 1 or 0 for a thought with no tools. */
	readonly steps: number;
};

/** Key and guardrail problems are not the model's; trying another model cannot help. */
function stopsTheChain(failure: ModelFailure): Refusal['code'] | null {
	if (failure.kind === 'no_key') return 'no_key';
	if (failure.kind === 'key_rejected') return 'key_rejected';
	if (failure.kind === 'screened') return 'screened';
	return null;
}

const unscreened = (model: string): Screening => ({ verdict: 'unknown', model });

export const thinkRules = {
	/** How many times a thought re-reads settings that changed under it before refusing. */
	settingsRereads: 2,
	/** The most model calls any caller may ask one thought for (recall R2). */
	maxSteps: 16
} as const;

/** Where a step's words came from when it read the web: they are the web's, not the agent's. */
const webSource = 'web search';

function checkLoop(input: ThinkInput): void {
	if (input.tools !== undefined && !input.onToolCalls) {
		throw new InvalidThoughtError('A thought with tools needs onToolCalls to run their calls.');
	}
	const steps = input.maxSteps;
	if (
		steps !== undefined &&
		(!Number.isInteger(steps) || steps < 1 || steps > thinkRules.maxSteps)
	) {
		throw new InvalidThoughtError(`A thought takes 1 to ${thinkRules.maxSteps} steps.`);
	}
	const share = input.budgetShare;
	if (share !== undefined && !(share > 0 && share <= 1)) {
		throw new InvalidThoughtError('A share of the budget is more than 0 and at most 1.');
	}
	if (input.finalInstruction !== undefined && !input.finalInstruction.trim()) {
		throw new InvalidThoughtError('A final instruction says something.');
	}
}

/** What the screen says about one text. The port promises not to throw; this keeps a broken one from losing the thought. */
function screenText(deps: ThinkingDependencies, text: string, signal?: AbortSignal) {
	return deps.screen.screen(text, signal).catch(() => unscreened('screen-failed'));
}

/**
 * Screens the parts from `from` on, once each: content (and, when asked, instructions) as before,
 * and each outside piece of a tool's answer (recall R2). The agent's own words are never screened:
 * they are not someone else's to inject through.
 */
async function screenParts(
	deps: ThinkingDependencies,
	input: ThinkInput,
	parts: readonly PromptPart[],
	from: number
): Promise<ScreenedPart[]> {
	const jobs: Promise<ScreenedPart>[] = [];
	for (let index = from; index < parts.length; index++) {
		const part = parts[index];
		if (part.trust === 'content' || (input.screen === 'all' && part.trust === 'instruction')) {
			const chosen = part as ContentPart | InstructionPart;
			jobs.push(
				screenText(deps, chosen.content, input.signal).then((screening) => ({
					index,
					trust: chosen.trust,
					source: chosen.trust === 'content' ? chosen.source : 'instruction',
					screening
				}))
			);
		} else if (part.trust === 'tool') {
			for (const [piece, { source, text }] of part.content.entries()) {
				jobs.push(
					screenText(deps, text, input.signal).then((screening) => ({
						index,
						trust: 'content' as const,
						source,
						screening,
						piece
					}))
				);
			}
		}
	}
	return Promise.all(jobs);
}

/** One reservation and the model calls made on it so far (recall R2: one hold, extended per step). */
interface Open {
	readonly id: string;
	readonly model: ModelProfile;
	readonly key: AgentKey | null;
	readonly fallbacks: readonly ModelProfile[];
	calls: number;
	tokens: TokenUsage;
	cost: MicroUsd;
	sources: Set<CostSource>;
	latencyMs: number;
	outcome: 'answered' | 'failed';
}

const addTokens = (a: TokenUsage, b: TokenUsage): TokenUsage => ({
	inputTokens: a.inputTokens + b.inputTokens,
	outputTokens: a.outputTokens + b.outputTokens,
	cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
	cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens
});

/** `reported` only if every call reported; any call priced from the list makes it `catalogue`. */
function costSourceOf(sources: ReadonlySet<CostSource>): CostSource {
	if (sources.has('catalogue')) return 'catalogue';
	if (sources.has('reported')) return 'reported';
	return 'none';
}

/** What an answered call cost: what the provider said, else its tokens and searches at list prices. */
function answeredCost(model: ModelProfile, answer: ModelAnswer): MicroUsd {
	if (answer.reportedCostMicroUsd !== null) return answer.reportedCostMicroUsd;
	return (
		costOf(model.pricing, answer.tokens) +
		(answer.searches ?? 0) * (model.otherPrices.perSearch ?? 0)
	);
}

/**
 * The brain's one entry point. Screens untrusted content and wraps it so the model reads it as
 * data, routes the task to one of the agent's models, reserves the worst-case cost against the
 * agent's budget, calls the model on the owner's key, and records what it actually cost. A model
 * that is down or rate-limited hands over to the next in the route, each model's calls reserved and
 * recorded on their own.
 *
 * With tools (recall R2) a thought is a loop of steps on one reservation: each step calls the model
 * with the tools; calls go to `onToolCalls`, whose answers come back as tool parts for the next
 * step; the reservation is extended before each later step and settled once. It ends when a step
 * answers in text, when the caller stops it, or at `maxSteps`, whose step may call no tool.
 *
 * It never spends without a reservation: if the ledger cannot be reached, nothing is called. A
 * refusal is a normal answer, not an error.
 */
export async function think(deps: ThinkingDependencies, input: ThinkInput): Promise<Thought> {
	if (!isTaskKind(input.task)) throw new InvalidThoughtError(`"${input.task}" is not a task kind.`);
	if (!input.agent?.id || !input.agent.name) {
		throw new InvalidThoughtError('A thought is always for an agent.');
	}
	const problem = checkPrompt(input.messages);
	if (problem) throw new InvalidThoughtError(problem);
	checkLoop(input);

	const tools = input.tools && input.tools.length > 0 ? input.tools : undefined;
	const maxSteps = input.maxSteps ?? 1;
	const scope = { organizationId: input.organizationId, agent: input.agent };
	let screening: ScreenedPart[] = [];
	let ledgerRowsWritten = 0;
	let ledgerBytes = 0;
	let ledgerCalls = 0;
	let attempts = 0;
	let steps = 0;
	const metered = (meter: LedgerMeter | undefined) => {
		if (!meter) return;
		ledgerRowsWritten += meter.rowsWritten;
		ledgerBytes = meter.databaseSize;
	};
	const meter = (): ThoughtMeter => ({ ledgerRowsWritten, ledgerBytes, ledgerCalls });
	const refuse = (code: Refusal['code'] | Refusal): Thought => ({
		ok: false,
		refusal: typeof code === 'string' ? refusal(code) : code,
		attempts,
		screening,
		meter: meter(),
		steps
	});

	// The models the agent can route over: its key's list, read once per thought (again only if the
	// key itself changed under the thought); the rehearsal list for an agent with no key, outside
	// production; and none otherwise, so the ledger refuses "no key" and records it.
	const lists = new Map<string, Promise<readonly ModelProfile[] | null>>();
	const modelsFor = (settings: StoredSettings): Promise<readonly ModelProfile[] | null> => {
		const key = settings.key;
		if (!key) return Promise.resolve(deps.rehearsal ? deps.rehearsalModels : []);
		let list = lists.get(key.connectionId);
		if (!list) {
			list = listOf(deps, scope, key, { signal: input.signal }).then(
				(read) => read?.models ?? null
			);
			lists.set(key.connectionId, list);
		}
		return list;
	};

	// The settings and the chain routed from them. Read again when the ledger says they changed
	// since: a budget lowered or a key changed between reading and reserving must apply. The chain is
	// null when the key's list cannot be read and none was kept: nothing can be routed, so nothing is
	// called.
	const readRoute = async () => {
		ledgerCalls++;
		const settings = await deps.settings.read(scope);
		const models = await modelsFor(settings);
		return { settings, chain: models && chainFor(settings, input.task, models, deps.now()) };
	};
	let routed;
	try {
		routed = await readRoute();
	} catch {
		return refuse('ledger_unavailable');
	}
	if (!routed.chain) return refuse('models_unlisted');
	let rereads = 0;
	/** Settings changed under the thought: read them again, within bounds. A refusal, or null. */
	const reroute = async (): Promise<Thought | null> => {
		// Two saves landing between a read and a reserve, twice over, is an owner editing in a loop;
		// refusing then is safer than chasing them.
		if (++rereads > thinkRules.settingsRereads) return refuse('ledger_unavailable');
		try {
			routed = await readRoute();
		} catch {
			return refuse('ledger_unavailable');
		}
		if (!routed.chain) return refuse('models_unlisted');
		candidates = routed.chain;
		return null;
	};

	// The prompt grows by each step's calls and their answers. The boundary is fixed for the thought,
	// and every part is screened once, when it arrives.
	const parts: PromptPart[] = [...input.messages];
	screening = await screenParts(deps, input, parts, 0);
	const boundary = deps.newBoundary();
	const prompt = () => {
		const contents = new Map<number, Screening>();
		const pieces = new Map<string, Screening>();
		for (const part of screening) {
			if (part.piece === undefined) contents.set(part.index, part.screening);
			else pieces.set(pieceKey(part.index, part.piece), part.screening);
		}
		// With tools the reading guidance is there from step 1, so the prefix never changes.
		return spotlight(parts, contents, boundary, { pieces, guide: tools !== undefined });
	};

	const { maxOutputTokens, reasoning } = profileOf(input.task);
	const causeId = input.causeId ?? null;
	const citations = new Map<string, Citation>();
	let searches = 0;

	let candidates: readonly ModelProfile[] = routed.chain;
	let open: Open | null = null;
	let usage: UsageRecord | null = null;

	/** Settles the open reservation: everything its calls cost, in one record. */
	const settleOpen = async (): Promise<void> => {
		const held = open;
		if (!held) return;
		open = null;
		const settlement: Settlement = {
			reservationId: held.id,
			outcome: held.outcome,
			tokens: held.tokens,
			costMicroUsd: held.cost,
			costSource: costSourceOf(held.sources),
			latencyMs: held.latencyMs,
			at: deps.now(),
			...(held.calls > 1 ? { calls: held.calls } : {})
		};
		ledgerCalls++;
		// The record is this settlement's, or none: never an earlier reservation's.
		usage = null;
		try {
			const { meter: settled, ...record } = await deps.ledger.settle(scope, settlement);
			metered(settled);
			usage = record;
		} catch (cause) {
			// The calls were paid for and are real; losing the record must not lose the answer. The
			// reservation stays counted until it expires, so the budget errs on the safe side.
			console.error('thinking: could not settle a reservation', cause);
		}
	};

	let step = 1;
	let lastStep = false;
	let toldToAnswer = false;
	for (;;) {
		const toolChoice: ToolChoice | undefined = tools
			? step >= maxSteps || lastStep
				? 'none'
				: 'auto'
			: undefined;
		// Before the step that may call no tool, once tools were called: the caller's words, once (a
		// fallback for the same step hears them in the same place).
		if (toolChoice === 'none' && step > 1 && input.finalInstruction && !toldToAnswer) {
			toldToAnswer = true;
			const from = parts.length;
			parts.push({ trust: 'instruction', role: 'user', content: input.finalInstruction });
			screening = [...screening, ...(await screenParts(deps, input, parts, from))];
		}
		const messages = prompt();
		const inputTokens = estimateInputTokens(messages, tools);

		// Hold the step's worst case: a new reservation for the first step and after a fallback or a
		// settings change; otherwise the open one, extended by one more call.
		if (open) {
			const held: Open = open;
			let extended;
			ledgerCalls++;
			try {
				extended = await deps.ledger.extend({
					...scope,
					reservationId: held.id,
					model: held.model,
					spentMicroUsd: held.cost,
					inputTokens,
					maxOutputTokens,
					settingsVersion: routed.settings.version,
					...(input.budgetShare === undefined ? {} : { budgetShare: input.budgetShare }),
					...(input.webSearch ? { webSearch: true } : {}),
					at: deps.now()
				});
			} catch {
				await settleOpen();
				return refuse('ledger_unavailable');
			}
			metered(extended.meter);
			if (!extended.ok) {
				await settleOpen();
				if (!extended.stale) return refuse(extended.refusal);
				const refused = await reroute();
				if (refused) return refused;
				continue;
			}
		} else {
			let reservation;
			ledgerCalls++;
			try {
				reservation = await deps.ledger.reserve({
					...scope,
					task: input.task,
					causeId,
					chain: candidates,
					settingsVersion: routed.settings.version,
					rehearsal: deps.rehearsal,
					cap: routed.settings.dailyBudgetMicroUsd,
					inputTokens,
					maxOutputTokens,
					...(input.budgetShare === undefined ? {} : { budgetShare: input.budgetShare }),
					...(input.webSearch ? { webSearch: true } : {}),
					at: deps.now()
				});
			} catch {
				return refuse('ledger_unavailable');
			}
			metered(reservation.meter);
			if (!reservation.ok && reservation.stale) {
				const refused = await reroute();
				if (refused) return refused;
				continue;
			}
			if (!reservation.ok) return refuse(reservation.refusal);
			open = {
				id: reservation.id,
				model: reservation.model,
				key: reservation.key,
				fallbacks: reservation.fallbacks,
				calls: 0,
				tokens: noTokens,
				cost: 0,
				sources: new Set(),
				latencyMs: 0,
				outcome: 'answered'
			};
		}

		const held: Open = open;
		attempts++;
		const model = held.model;
		const started = deps.now().getTime();
		// Each model call streams under its own attempt number, across steps and fallbacks. Once this
		// call has answered or failed it says nothing more, so a slow delta can never land in the next
		// attempt's preview.
		const attempt = attempts;
		const listener = input.onText;
		let listening = true;
		const onText =
			listener &&
			((delta: string) => {
				if (!listening) return;
				try {
					listener(delta, attempt);
				} catch {
					// A preview is not worth a paid call: the listener's fault never fails the thought.
				}
			});
		// The effort the task asks for, as this model accepts it.
		const effort = fitReasoning(reasoning, model);
		const answer = await deps.gateway.complete({
			organizationId: input.organizationId,
			trace: { agent: input.agent.id, task: input.task, causeId },
			model,
			key: held.key,
			messages,
			...(tools ? { tools, toolChoice } : {}),
			// Offered on every step; the model decides whether to search (recall R2, decision 4).
			...(input.webSearch ? { webSearch: true } : {}),
			maxOutputTokens: Math.min(maxOutputTokens, model.maxOutputTokens),
			...(effort ? { reasoning: effort } : {}),
			// The first call on a reservation keeps its id, as before; later ones say which step.
			requestId: held.calls === 0 ? held.id : `${held.id}:${held.calls + 1}`,
			signal: input.signal,
			onText
		});
		listening = false;
		held.calls++;
		held.latencyMs += Math.max(0, deps.now().getTime() - started);

		if (!answer.ok) {
			// A failed call adds what it was charged, if anything, to the open reservation.
			held.outcome = 'failed';
			if (answer.reportedCostMicroUsd !== undefined) {
				held.cost += answer.reportedCostMicroUsd;
				held.sources.add('reported');
			} else {
				held.sources.add('none');
			}
			await settleOpen();
			const stop = stopsTheChain(answer);
			if (stop) return refuse(stop);
			if (held.fallbacks.length === 0) return refuse('models_failed');
			// The next model takes the same step, with the conversation so far.
			candidates = held.fallbacks;
			continue;
		}

		held.outcome = 'answered';
		held.tokens = addTokens(held.tokens, answer.tokens);
		held.cost += answeredCost(model, answer);
		held.sources.add(answer.reportedCostMicroUsd === null ? 'catalogue' : 'reported');
		steps++;
		for (const cited of answer.citations) {
			if (!citations.has(cited.url)) citations.set(cited.url, cited);
		}
		searches += answer.searches ?? 0;

		const answered = (calls: readonly ToolCall[]): Thought => ({
			ok: true,
			text: answer.text,
			model: answer.servedBy,
			usage,
			attempts,
			rehearsed: held.key === null,
			screening,
			meter: meter(),
			steps,
			toolCalls: calls,
			citations: [...citations.values()],
			searches
		});

		if (toolChoice !== 'auto' || answer.toolCalls.length === 0) {
			// Text, or calls the model made though it was told it could not: the thought ends here.
			await settleOpen();
			return answered(tools ? answer.toolCalls : []);
		}

		// The step's own words go back as the agent's, with its calls; words written after reading
		// the web are the web's, so they go back as content (ADR 0005 rule 5d).
		const searched = answer.citations.length > 0 || (answer.searches ?? 0) > 0;
		const from = parts.length;
		if (searched && answer.text.trim()) {
			parts.push({ trust: 'content', source: webSource, content: answer.text });
		}
		parts.push({
			trust: 'self',
			content: searched ? '' : answer.text,
			toolCalls: answer.toolCalls
		});
		let next: ToolStep;
		try {
			next = await input.onToolCalls!(answer.toolCalls, { step, maxSteps });
		} catch (error) {
			await settleOpen();
			throw error;
		}
		if (next.kind === 'stop') {
			await settleOpen();
			return answered(answer.toolCalls);
		}
		const misfit = misfitOf(answer.toolCalls, next.results);
		if (misfit) {
			await settleOpen();
			throw new InvalidThoughtError(misfit);
		}
		parts.push(...next.results);
		screening = [...screening, ...(await screenParts(deps, input, parts, from))];
		lastStep = next.last === true;
		step++;
	}
}

/** Why a step's results do not answer its calls (one each, in order), or null. */
function misfitOf(calls: readonly ToolCall[], results: readonly ToolResultPart[]): string | null {
	if (results.length !== calls.length) {
		return `A step made ${calls.length} calls; each needs one result, in order.`;
	}
	for (const [index, result] of results.entries()) {
		if (result?.trust !== 'tool' || result.callId !== calls[index].id) {
			return `Result ${index + 1} does not answer call "${calls[index].id}".`;
		}
	}
	const problem = checkPrompt([{ trust: 'self', content: '', toolCalls: calls }, ...results]);
	return problem;
}
