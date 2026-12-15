import type { ModelId } from '../../domain/model';
import type {
	ModelAnswer,
	ModelFailure,
	ModelGateway,
	ModelRequest
} from '../../ports/model-gateway';

// A gateway that answers without calling any model: for tests, and for rehearsing the whole thinking
// flow (routing, budgets, the usage view) on a machine with no model key. It counts tokens roughly
// as a real provider would (about four characters a token) and reports no cost, so usage is priced
// from the model list exactly as a real call with no reported cost would be.

export type Scripted = (request: ModelRequest) =>
	| (Omit<
			ModelAnswer,
			'ok' | 'tokens' | 'servedBy' | 'reportedCostMicroUsd' | 'toolCalls' | 'citations' | 'searches'
	  > & {
			readonly reportedCostMicroUsd?: number | null;
			/** Recall R2: the calls a scripted model makes. Default none. */
			readonly toolCalls?: ModelAnswer['toolCalls'];
			/** Recall R2, decision 4: a scripted search's sources. Default none. */
			readonly citations?: ModelAnswer['citations'];
			readonly searches?: number | null;
	  })
	| (Omit<ModelFailure, 'ok'> & {
			/** Text the model streamed before it failed: a provider that breaks part-way (agents stage 8). */
			readonly streamed?: string;
	  });

export interface FakeGatewayOptions {
	/**
	 * Whether a request's key works. Defaults to any request working, keyed or not (a test
	 * rehearsing without a key). Return false to answer `no_key`.
	 */
	readonly connected?: (request: ModelRequest) => boolean;
	/** Decides each answer. Defaults to a short acknowledgement of the last message. */
	readonly script?: Scripted;
	/**
	 * Delay between the words passed to `onText`, in milliseconds (agents stage 8). 0, the default:
	 * no delay. Only a request that listens is paced, so a turn nobody watches is as fast as ever.
	 */
	readonly paceMs?: number;
}

export interface FakeGateway extends ModelGateway {
	/** Every request it was given, in order. */
	readonly requests: readonly ModelRequest[];
}

const tokens = (text: string) => Math.max(1, Math.ceil(text.length / 4));

/** The stage 3 rehearsal: says which model would have answered, and what it heard. */
export const rehearse: Scripted = (request) => {
	const last = [...request.messages].reverse().find((message) => message.role === 'user');
	const heard = (last?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
	return {
		text: `(Rehearsal: no model was called.) ${request.model.name} would answer: "${heard}"`
	};
};

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createFakeGateway(options: FakeGatewayOptions): FakeGateway {
	const requests: ModelRequest[] = [];
	const script: Scripted = options.script ?? rehearse;
	const paceMs = Math.max(0, options.paceMs ?? 0);

	/** Says the text a word at a time, as a model streams it, waiting `paceMs` between words. */
	async function say(request: ModelRequest, text: string): Promise<void> {
		if (!request.onText || !text) return;
		const words = text.split(/(?<= )/);
		for (const [index, word] of words.entries()) {
			if (index > 0 && paceMs > 0) await pause(paceMs);
			request.onText(word);
		}
	}

	return {
		requests,
		async complete(request): Promise<ModelAnswer | ModelFailure> {
			requests.push(request);
			if (options.connected && !options.connected(request)) {
				return { ok: false, kind: 'no_key', message: 'No key.', retryable: false };
			}
			const outcome = script(request);
			if ('kind' in outcome) {
				const { streamed, ...failure } = outcome;
				await say(request, streamed ?? '');
				return { ok: false, ...failure };
			}

			const text = outcome.text.slice(0, request.maxOutputTokens * 4);
			await say(request, text);
			const prompt = request.messages.reduce((sum, message) => sum + tokens(message.content), 0);
			return {
				ok: true,
				text,
				tokens: {
					inputTokens: prompt,
					outputTokens: tokens(text),
					cachedInputTokens: 0,
					cacheWriteTokens: 0
				},
				reportedCostMicroUsd: outcome.reportedCostMicroUsd ?? null,
				servedBy: request.model.id as ModelId,
				toolCalls: outcome.toolCalls ?? [],
				citations: outcome.citations ?? [],
				searches: outcome.searches ?? null
			};
		}
	};
}
