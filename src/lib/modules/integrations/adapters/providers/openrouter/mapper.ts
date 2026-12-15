import {
	gatewayCodes,
	OpenRouterHttpError,
	type OpenRouterChatResponse,
	type OpenRouterModel,
	type OpenRouterModelList,
	type OpenRouterUsage
} from './client';
import {
	EFFORTS,
	isEffort,
	type Citation,
	type ConverseOutput,
	type ListedModel,
	type ToolCall
} from '../../../domain/ai-generate';
import type { GenerationResult } from '../../../ports/language-model';
import type { IntegrationFailure } from '../../../domain/integration-result';

// Translates OpenRouter DTOs into capability values and vendor errors into the shared failure shape.
// Nothing vendor-shaped crosses this boundary.

export function toGenerationResult(dto: OpenRouterChatResponse): GenerationResult {
	return {
		text: dto.choices[0]?.message.content ?? '',
		model: dto.model
	};
}

const whole = (value: number | undefined) =>
	typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

/** The `chat.converse` output: the reply, the calls and sources it made, and usage accounting. */
export function toConversationResult(dto: OpenRouterChatResponse): ConverseOutput {
	const usage = dto.usage ?? {};
	const cost = usage.cost;
	const message = dto.choices[0]?.message;
	const toolCalls = toolCallsOf(message?.tool_calls);
	const citations = citationsOf(message?.annotations);
	const searches = searchesOf(usage);
	return {
		...toGenerationResult(dto),
		...(dto.choices[0]?.finish_reason === 'length' ? { truncated: true as const } : {}),
		...(toolCalls.length > 0 ? { toolCalls } : {}),
		...(citations.length > 0 ? { citations } : {}),
		usage: {
			inputTokens: whole(usage.prompt_tokens),
			outputTokens: whole(usage.completion_tokens),
			cachedInputTokens: whole(usage.prompt_tokens_details?.cached_tokens),
			cacheWriteTokens: whole(usage.prompt_tokens_details?.cache_write_tokens),
			...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {}),
			...(searches === undefined ? {} : { searches })
		}
	};
}

function toolCallsOf(calls: OpenRouterChatResponse['choices'][number]['message']['tool_calls']) {
	const found: ToolCall[] = [];
	for (const [index, call] of (calls ?? []).entries()) {
		const name = call.function?.name;
		if (!name) continue;
		// A server tool's call (web search) is OpenRouter's to run, never the caller's (recall R2).
		if ((call.type && call.type !== 'function') || name.startsWith('openrouter:')) continue;
		const args = call.function?.arguments;
		found.push({
			id: call.id || `call_${index}`,
			name,
			arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {})
		});
	}
	return found;
}

/** Each source once, in the order the answer first cited it. */
function citationsOf(
	annotations: OpenRouterChatResponse['choices'][number]['message']['annotations']
) {
	const found = new Map<string, Citation>();
	for (const annotation of annotations ?? []) {
		const cited = annotation.type === 'url_citation' ? annotation.url_citation : undefined;
		if (!cited?.url || found.has(cited.url)) continue;
		found.set(cited.url, { url: cited.url, ...(cited.title ? { title: cited.title } : {}) });
	}
	return [...found.values()];
}

function searchesOf(usage: OpenRouterUsage): number | undefined {
	const count =
		usage.server_tool_use_details?.web_search_requests ??
		usage.server_tool_use?.web_search_requests;
	return typeof count === 'number' && Number.isFinite(count) && count >= 0
		? Math.round(count)
		: undefined;
}

// ---------------------------------------------------------------------------------------------
// models.list

/** The endpoint `chat.converse` calls. An entry that names its endpoints must include it. */
const conversing = '/api/v1/chat/completions';

/** OpenRouter's sampling parameters, in the order the app lists them. */
const samplingParameters = [
	'temperature',
	'top_p',
	'top_k',
	'min_p',
	'top_a',
	'seed',
	'frequency_penalty',
	'presence_penalty',
	'repetition_penalty',
	'stop',
	'logprobs',
	'top_logprobs',
	'logit_bias'
] as const;

/**
 * OpenRouter's list in the app's terms: every model `chat.converse` can call. Left out: entries that
 * name their endpoints without chat completions (the `:batch` ids), and entries without a price of
 * their own (routers publish `-1`: their price is whatever model they pick), which nothing could
 * budget a call by. An entry that cannot be read is skipped, not allowed to fail the whole list.
 */
export function toListedModels(dto: OpenRouterModelList): ListedModel[] {
	const models: ListedModel[] = [];
	for (const entry of dto.data) {
		if (!entry || typeof entry !== 'object') continue;
		if (Array.isArray(entry.endpoints) && !entry.endpoints.includes(conversing)) continue;
		const model = toListedModel(entry);
		if (model) models.push(model);
	}
	return models;
}

function toListedModel(entry: OpenRouterModel): ListedModel | null {
	const id = typeof entry.id === 'string' ? entry.id.trim() : '';
	const pricing = entry.pricing ?? {};
	const input = perMillion(pricing.prompt);
	const output = perMillion(pricing.completion);
	const contextWindow = count(entry.context_length) ?? count(entry.top_provider?.context_length);
	if (!id || input === undefined || output === undefined || contextWindow === undefined) {
		return null;
	}

	const parameters = new Set(entry.supported_parameters ?? []);
	const version =
		text(entry.alias_target?.slug) ??
		(text(entry.canonical_slug) && entry.canonical_slug !== id
			? text(entry.canonical_slug)
			: undefined);
	const released =
		typeof entry.created === 'number' && Number.isFinite(entry.created)
			? new Date(entry.created * 1_000).toISOString().slice(0, 10)
			: undefined;
	const maxOutputTokens = count(entry.top_provider?.max_completion_tokens);
	const perRequest = numbers(entry.per_request_limits);
	const searchPrice = usd(pricing.web_search);

	return {
		id,
		...(version ? { version } : {}),
		name: withoutMaker(text(entry.name) ?? id),
		maker: id.replace(/^~/, '').split('/')[0],
		...optional('description', text(entry.description)),
		...optional('released', released),
		...optional('retires', text(entry.expiration_date)),
		...optional('knowledgeCutoff', text(entry.knowledge_cutoff)),
		...optional('openWeights', bool(entry.is_open_weight)),
		limits: {
			contextWindow,
			...optional('maxOutputTokens', maxOutputTokens),
			...(perRequest ? { perRequest } : {})
		},
		modalities: {
			input: words(entry.architecture?.input_modalities),
			output: words(entry.architecture?.output_modalities)
		},
		tools: parameters.has('tools')
			? {
					supported: true,
					forced: parameters.has('tool_choice'),
					parallel: parameters.has('parallel_tool_calls'),
					strict: parameters.has('strict_tool_schemas')
				}
			: { supported: false },
		// Native search: a price per search, or search options the model takes. OpenRouter's Exa
		// plug-in works on any model, but its price is not in the list, so it does not count.
		search:
			searchPrice !== undefined || parameters.has('web_search_options')
				? { supported: true, options: parameters.has('web_search_options') }
				: { supported: false },
		reasoning: reasoningOf(entry, parameters),
		structure: {
			schema: parameters.has('structured_outputs'),
			json: parameters.has('response_format')
		},
		sampling: samplingParameters.filter((name) => parameters.has(name)),
		prices: {
			input,
			output,
			...optional('cachedInput', perMillion(pricing.input_cache_read)),
			...optional('cacheWrite', perMillion(pricing.input_cache_write)),
			...optional('cacheWrite1h', perMillion(pricing.input_cache_write_1h)),
			...optional('reasoning', perMillion(pricing.internal_reasoning)),
			...optional('audioIn', perMillion(pricing.audio)),
			...optional('audioOut', perMillion(pricing.audio_output)),
			...optional('imageIn', perMillion(pricing.image)),
			...optional('imageOut', perMillion(pricing.image_output)),
			...optional('perRequestUsd', usd(pricing.request)),
			...optional('perSearchUsd', searchPrice),
			...optional('longContext', longContextOf(pricing.overrides))
		},
		...optional('moderated', bool(entry.top_provider?.is_moderated)),
		evidence: evidenceOf(entry.benchmarks),
		source: entry
	};
}

function reasoningOf(
	entry: OpenRouterModel,
	parameters: ReadonlySet<string>
): ListedModel['reasoning'] {
	const given = entry.reasoning;
	if (!given && !parameters.has('reasoning')) return { supported: false };
	const efforts = EFFORTS.filter((effort) => (given?.supported_efforts ?? []).includes(effort));
	return {
		supported: true,
		...optional('mandatory', bool(given?.mandatory)),
		...(efforts.length > 0 ? { efforts } : {}),
		...(isEffort(given?.default_effort) ? { defaultEffort: given.default_effort } : {}),
		...(parameters.has('include_reasoning') ? { returnsText: true } : {})
	};
}

/**
 * The long-context price: the override that starts at a prompt length, the lowest such threshold.
 * Overrides by time of day (`utc_start`, `utc_days`) are not long-context prices; they stay in
 * `source`.
 */
function longContextOf(overrides: unknown): ListedModel['prices']['longContext'] {
	if (!Array.isArray(overrides)) return undefined;
	const byLength = overrides
		.filter(
			(override): override is Record<string, unknown> =>
				typeof override === 'object' &&
				override !== null &&
				typeof override.min_prompt_tokens === 'number' &&
				!('utc_start' in override) &&
				!('utc_end' in override) &&
				!('utc_days' in override)
		)
		.sort((a, b) => (a.min_prompt_tokens as number) - (b.min_prompt_tokens as number));
	for (const override of byLength) {
		const input = perMillion(override.prompt);
		const output = perMillion(override.completion);
		if (input === undefined || output === undefined) continue;
		return {
			aboveInputTokens: override.min_prompt_tokens as number,
			input,
			output,
			...optional('cachedInput', perMillion(override.input_cache_read)),
			...optional('cacheWrite', perMillion(override.input_cache_write))
		};
	}
	return undefined;
}

const artificialAnalysis = 'Artificial Analysis';
/** The one figure OpenRouter publishes as overall quality. */
const generalIndex = 'intelligence_index';

function evidenceOf(benchmarks: OpenRouterModel['benchmarks']): ListedModel['evidence'] {
	const evidence: ListedModel['evidence'] = [];
	for (const [key, value] of Object.entries(benchmarks?.artificial_analysis ?? {})) {
		if (typeof value !== 'number' || !Number.isFinite(value)) continue;
		evidence.push({
			source: artificialAnalysis,
			name: label(key),
			value,
			...(key === generalIndex ? { general: true } : {})
		});
	}
	for (const row of benchmarks?.design_arena ?? []) {
		if (!row || typeof row.elo !== 'number' || !Number.isFinite(row.elo)) continue;
		evidence.push({
			source: 'Design Arena',
			name: `${label(row.arena || 'design')} arena`,
			...(typeof row.category === 'string' ? { category: row.category } : {}),
			value: row.elo,
			...(Number.isInteger(row.rank) ? { rank: row.rank } : {})
		});
	}
	return evidence;
}

/** `finance_and_accounting_index` → "Finance and accounting index". */
function label(key: string): string {
	const spaced = key.replace(/_/g, ' ').trim();
	return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** "Anthropic: Claude Haiku 5.5" → "Claude Haiku 5.5". A name without the prefix stays as it is. */
function withoutMaker(name: string): string {
	const at = name.indexOf(': ');
	return at > 0 ? name.slice(at + 2).trim() || name : name;
}

/** A USD amount from OpenRouter's decimal string; absent when not given, unreadable, or negative. */
function usd(value: unknown): number | undefined {
	const amount = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
	return Number.isFinite(amount) && amount >= 0 ? amount : undefined;
}

/** USD per token → USD per million tokens, without the float noise of the multiplication. */
function perMillion(value: unknown): number | undefined {
	const perToken = usd(value);
	return perToken === undefined ? undefined : Number((perToken * 1_000_000).toPrecision(12));
}

function count(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function text(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function bool(value: unknown): boolean | undefined {
	return typeof value === 'boolean' ? value : undefined;
}

function words(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((word): word is string => typeof word === 'string')
		: [];
}

function numbers(value: unknown): Record<string, number> | undefined {
	if (!value || typeof value !== 'object') return undefined;
	const found = Object.entries(value).flatMap(([key, raw]) => {
		const amount = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
		return Number.isFinite(amount) ? [[key, amount] as const] : [];
	});
	return found.length > 0 ? Object.fromEntries(found) : undefined;
}

/** `{ [key]: value }`, or nothing when the value is absent: nulls are omitted, never zeroed. */
function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
	return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

export function toIntegrationFailure(error: unknown): IntegrationFailure {
	if (error instanceof OpenRouterHttpError) {
		// The AI Gateway answered, not OpenRouter.
		if (error.gatewayCode === gatewayCodes.promptBlocked) {
			return {
				code: 'blocked',
				message: "The AI Gateway's guardrails blocked the prompt.",
				retryable: false
			};
		}
		if (error.gatewayCode === gatewayCodes.responseBlocked) {
			return {
				code: 'blocked',
				message: "The AI Gateway's guardrails blocked the model's answer.",
				retryable: false
			};
		}
		if (error.gatewayCode === gatewayCodes.unauthorized) {
			// The app's gateway token, not the tenant's key: the tenant cannot fix this by reconnecting.
			return {
				code: 'provider-error',
				message: "The AI Gateway rejected the app's gateway token.",
				retryable: false
			};
		}
		if (error.status === 401 || error.status === 403) {
			return {
				code: 'authentication',
				message: 'OpenRouter rejected the API key.',
				retryable: false
			};
		}
		if (error.status === 429) {
			return { code: 'rate-limited', message: 'OpenRouter rate limit reached.', retryable: true };
		}
		if (error.status === 400) {
			return {
				code: 'invalid-request',
				message: error.detail || 'OpenRouter rejected the request.',
				retryable: false
			};
		}
		if (error.status >= 500) {
			return { code: 'unavailable', message: 'OpenRouter is unavailable.', retryable: true };
		}
		return {
			code: 'provider-error',
			message: `OpenRouter error ${error.status}.`,
			retryable: false
		};
	}
	return {
		code: 'provider-error',
		message: error instanceof Error ? error.message : 'Unknown OpenRouter error.',
		retryable: false
	};
}
