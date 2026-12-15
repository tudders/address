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
	type ToolCall,
	type ToolDefinition
} from '../domain/model';
import {
	checkPrompt,
	spotlight,
	type ContentPart,
	type InstructionPart,
	type PromptPart,
	type ScreenedPart,
	type Screening,
	type ToolResultPart
} from '../domain/prompt';
import { refusal, type Refusal } from '../domain/refusal';
import { chainFor, type StoredSettings } from '../domain/routing';
import { isTaskKind, profileOf, type TaskKind } from '../domain/task';
import type { UsageRecord } from '../domain/usage';
import type { ModelFailure } from '../ports/model-gateway';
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

async function screenParts(deps: ThinkingDependencies, input: ThinkInput): Promise<ScreenedPart[]> {
	const chosen = input.messages
		.map((part, index) => ({ part, index }))
		// The agent's own words are never screened: they are not someone else's to inject through.
		// A tool part's pieces are screened by the step loop (recall R2, workstream A).
		.filter(
			(entry): entry is { part: ContentPart | InstructionPart; index: number } =>
				entry.part.trust === 'content' ||
				(input.screen === 'all' && entry.part.trust === 'instruction')
		);
	return Promise.all(
		chosen.map(async ({ part, index }) => ({
			index,
			trust: part.trust,
			source: part.trust === 'content' ? part.source : 'instruction',
			// The port promises not to throw; this keeps a broken screen from losing the thought.
			screening: await deps.screen
				.screen(part.content, input.signal)
				.catch(() => unscreened('screen-failed'))
		}))
	);
}

/**
 * The brain's one entry point. Screens untrusted content and wraps it so the model reads it as
 * data, routes the task to one of the agent's models, reserves the worst-case cost against the
 * agent's budget, calls the model on the owner's key, and records what it actually cost. A model
 * that is down or rate-limited hands over to the next in the route, each attempt reserved and
 * recorded on its own.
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
	if (
		input.tools !== undefined ||
		input.onToolCalls !== undefined ||
		input.maxSteps !== undefined ||
		input.budgetShare !== undefined ||
		input.webSearch !== undefined
	) {
		// Recall R2, workstream A: the step loop, `budgetShare`, and web search.
		throw new Error('R2: not built (workstream A)');
	}

	const scope = { organizationId: input.organizationId, agent: input.agent };
	let screening: readonly ScreenedPart[] = [];
	let ledgerRowsWritten = 0;
	let ledgerBytes = 0;
	let ledgerCalls = 0;
	const metered = (meter: LedgerMeter | undefined) => {
		if (!meter) return;
		ledgerRowsWritten += meter.rowsWritten;
		ledgerBytes = meter.databaseSize;
	};
	const meter = (): ThoughtMeter => ({ ledgerRowsWritten, ledgerBytes, ledgerCalls });
	const refuse = (code: Refusal['code'], attempts = 0): Thought => ({
		ok: false,
		refusal: refusal(code),
		attempts,
		screening,
		meter: meter(),
		steps: 0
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

	screening = await screenParts(deps, input);
	const messages = spotlight(
		input.messages,
		new Map(screening.map((part) => [part.index, part.screening])),
		deps.newBoundary()
	);

	const inputTokens = estimateInputTokens(messages);
	const { maxOutputTokens, reasoning } = profileOf(input.task);
	const causeId = input.causeId ?? null;

	let candidates: readonly ModelProfile[] = routed.chain;
	let attempts = 0;
	let rereads = 0;
	for (;;) {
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
				at: deps.now()
			});
		} catch {
			return refuse('ledger_unavailable', attempts);
		}
		metered(reservation.meter);
		if (!reservation.ok && reservation.stale) {
			// Two saves landing between a read and a reserve, twice over, is an owner editing in a
			// loop; refusing then is safer than chasing them.
			if (++rereads > thinkRules.settingsRereads) return refuse('ledger_unavailable', attempts);
			try {
				routed = await readRoute();
			} catch {
				return refuse('ledger_unavailable', attempts);
			}
			if (!routed.chain) return refuse('models_unlisted', attempts);
			candidates = routed.chain;
			continue;
		}
		if (!reservation.ok) {
			return {
				ok: false,
				refusal: reservation.refusal,
				attempts,
				screening,
				meter: meter(),
				steps: 0
			};
		}

		attempts++;
		const model = reservation.model;
		const started = deps.now().getTime();
		// Each model tried streams under its own attempt number. Once this attempt has answered or
		// failed it says nothing more, so a slow delta can never land in the next attempt's preview.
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
			key: reservation.key,
			messages,
			maxOutputTokens: Math.min(maxOutputTokens, model.maxOutputTokens),
			...(effort ? { reasoning: effort } : {}),
			requestId: reservation.id,
			signal: input.signal,
			onText
		});
		listening = false;
		const finished = deps.now();
		const latencyMs = Math.max(0, finished.getTime() - started);

		if (answer.ok) {
			const reported = answer.reportedCostMicroUsd;
			const settlement: Settlement = {
				reservationId: reservation.id,
				outcome: 'answered',
				tokens: answer.tokens,
				costMicroUsd: reported ?? costOf(model.pricing, answer.tokens),
				costSource: reported === null ? 'catalogue' : 'reported',
				latencyMs,
				at: finished
			};
			let usage: UsageRecord | null = null;
			ledgerCalls++;
			try {
				const { meter: settled, ...record } = await deps.ledger.settle(scope, settlement);
				metered(settled);
				usage = record;
			} catch (cause) {
				// The answer was paid for and is real; losing the record must not lose the answer. The
				// reservation stays counted until it expires, so the budget errs on the safe side.
				console.error('thinking: could not settle a reservation', cause);
			}
			return {
				ok: true,
				text: answer.text,
				model: answer.servedBy,
				usage,
				attempts,
				rehearsed: reservation.key === null,
				screening,
				meter: meter(),
				steps: 1,
				toolCalls: [],
				citations: [],
				searches: 0
			};
		}

		ledgerCalls++;
		try {
			const failed = await deps.ledger.settle(scope, {
				reservationId: reservation.id,
				outcome: 'failed',
				tokens: noTokens,
				costMicroUsd: answer.reportedCostMicroUsd ?? 0,
				costSource: answer.reportedCostMicroUsd === undefined ? 'none' : 'reported',
				latencyMs,
				at: finished
			});
			metered(failed.meter);
		} catch (cause) {
			console.error('thinking: could not record a failed call', cause);
		}

		const stop = stopsTheChain(answer);
		if (stop) return refuse(stop, attempts);
		if (reservation.fallbacks.length === 0) return refuse('models_failed', attempts);
		candidates = reservation.fallbacks;
	}
}
