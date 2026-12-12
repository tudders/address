import type { ModelId } from '../../domain/model';
import type {
	ModelAnswer,
	ModelFailure,
	ModelGateway,
	ModelRequest
} from '../../ports/model-gateway';

// A gateway that answers without calling any model: for tests, and for rehearsing the whole thinking
// flow (routing, budgets, the usage view) on a machine with no model key. It counts tokens roughly
// as a real host would (about four characters a token) and reports no cost, so usage is priced
// from the catalogue exactly as a real call with no reported cost would be.

export type Scripted = (request: ModelRequest) =>
	| (Omit<ModelAnswer, 'ok' | 'tokens' | 'servedBy' | 'reportedCostMicroUsd'> & {
			readonly reportedCostMicroUsd?: number | null;
	  })
	| Omit<ModelFailure, 'ok'>;

export interface FakeGatewayOptions {
	/** The host whose catalogue models it stands in for. */
	readonly host: string;
	/**
	 * Whether a request's key works. Defaults to any request working, keyed or not (a test
	 * rehearsing without a key). Return false to answer `no_key`.
	 */
	readonly connected?: (request: ModelRequest) => boolean;
	/** Decides each answer. Defaults to a short acknowledgement of the last message. */
	readonly script?: Scripted;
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

export function createFakeGateway(options: FakeGatewayOptions): FakeGateway {
	const requests: ModelRequest[] = [];
	const script: Scripted = options.script ?? rehearse;

	return {
		host: options.host,
		requests,
		async complete(request): Promise<ModelAnswer | ModelFailure> {
			requests.push(request);
			if (options.connected && !options.connected(request)) {
				return { ok: false, kind: 'no_key', message: 'No key.', retryable: false };
			}
			const outcome = script(request);
			if ('kind' in outcome) return { ok: false, ...outcome };

			const text = outcome.text.slice(0, request.maxOutputTokens * 4);
			for (const word of text.split(/(?<= )/)) request.onText?.(word);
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
				servedBy: request.model.id as ModelId
			};
		}
	};
}
