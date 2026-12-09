import type { AgentRef } from '../domain/agent';
import { InvalidThoughtError } from '../domain/errors';
import {
	costOf,
	estimateInputTokens,
	noTokens,
	type ModelId,
	type ModelProfile
} from '../domain/model';
import {
	checkPrompt,
	spotlight,
	type PromptPart,
	type ScreenedPart,
	type Screening
} from '../domain/prompt';
import { refusal, type Refusal } from '../domain/refusal';
import { chainFor } from '../domain/routing';
import { isTaskKind, profileOf, type TaskKind } from '../domain/task';
import type { UsageRecord } from '../domain/usage';
import type { ModelFailure } from '../ports/model-gateway';
import type { Settlement } from '../ports/usage-ledger';
import type { ThinkingDependencies } from './dependencies';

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
	/** Streams the answer as it arrives, when the gateway can. */
	readonly onText?: (delta: string) => void;
}

export type Thought =
	| {
			readonly ok: true;
			readonly text: string;
			readonly model: ModelId;
			/** The record of the call that answered. Null only if the ledger could not record it. */
			readonly usage: UsageRecord | null;
			/** Models tried, including the one that answered. */
			readonly attempts: number;
			/** What the screen said about each screened part, for the caller to record. */
			readonly screening: readonly ScreenedPart[];
	  }
	| {
			readonly ok: false;
			readonly refusal: Refusal;
			readonly attempts: number;
			readonly screening: readonly ScreenedPart[];
	  };

/** Key and guardrail problems are not the model's; trying another model cannot help. */
function stopsTheChain(failure: ModelFailure): Refusal['code'] | null {
	if (failure.kind === 'no_key') return 'no_key';
	if (failure.kind === 'key_rejected') return 'key_rejected';
	if (failure.kind === 'screened') return 'screened';
	return null;
}

const unscreened = (model: string): Screening => ({ verdict: 'unknown', model });

async function screenParts(deps: ThinkingDependencies, input: ThinkInput): Promise<ScreenedPart[]> {
	const chosen = input.messages
		.map((part, index) => ({ part, index }))
		.filter(({ part }) => part.trust === 'content' || input.screen === 'all');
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
	if (!input.agent?.id || !input.agent.handle) {
		throw new InvalidThoughtError('A thought is always for an agent.');
	}
	const problem = checkPrompt(input.messages);
	if (problem) throw new InvalidThoughtError(problem);

	const scope = { organizationId: input.organizationId, agent: input.agent };
	let screening: readonly ScreenedPart[] = [];
	const refuse = (code: Refusal['code'], attempts = 0): Thought => ({
		ok: false,
		refusal: refusal(code),
		attempts,
		screening
	});

	let settings;
	try {
		settings = await deps.settings.read(scope);
	} catch {
		return refuse('ledger_unavailable');
	}

	const chain = chainFor(deps.catalogue.recommended(), settings, input.task)
		.map((id) => deps.catalogue.find(id))
		.filter((model): model is ModelProfile => model?.host === deps.gateway.host);

	let keyConnected: boolean;
	try {
		keyConnected = await deps.gateway.connected(input.organizationId);
	} catch {
		return refuse('models_failed');
	}

	screening = await screenParts(deps, input);
	const messages = spotlight(
		input.messages,
		new Map(screening.map((part) => [part.index, part.screening])),
		deps.newBoundary()
	);

	const inputTokens = estimateInputTokens(messages);
	const maxOutputTokens = profileOf(input.task).maxOutputTokens;
	const causeId = input.causeId ?? null;

	let candidates: readonly ModelProfile[] = chain;
	let attempts = 0;
	for (;;) {
		let reservation;
		try {
			reservation = await deps.ledger.reserve({
				...scope,
				task: input.task,
				causeId,
				chain: candidates,
				keyConnected,
				cap: settings.dailyBudgetMicroUsd,
				inputTokens,
				maxOutputTokens,
				at: deps.now()
			});
		} catch {
			return refuse('ledger_unavailable', attempts);
		}
		if (!reservation.ok) return { ok: false, refusal: reservation.refusal, attempts, screening };

		attempts++;
		const model = reservation.model;
		const started = deps.now().getTime();
		const answer = await deps.gateway.complete({
			organizationId: input.organizationId,
			trace: { agent: input.agent.handle, task: input.task, causeId },
			model,
			messages,
			maxOutputTokens: Math.min(maxOutputTokens, model.maxOutputTokens),
			requestId: reservation.id,
			signal: input.signal,
			onText: input.onText
		});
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
			try {
				usage = await deps.ledger.settle(scope, settlement);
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
				screening
			};
		}

		try {
			await deps.ledger.settle(scope, {
				reservationId: reservation.id,
				outcome: 'failed',
				tokens: noTokens,
				costMicroUsd: answer.reportedCostMicroUsd ?? 0,
				costSource: answer.reportedCostMicroUsd === undefined ? 'none' : 'reported',
				latencyMs,
				at: finished
			});
		} catch (cause) {
			console.error('thinking: could not record a failed call', cause);
		}

		const stop = stopsTheChain(answer);
		if (stop) return refuse(stop, attempts);
		if (reservation.fallbacks.length === 0) return refuse('models_failed', attempts);
		candidates = reservation.fallbacks;
	}
}
