import {
	reasoningEfforts,
	type ModelEvidence,
	type ModelOtherPrices,
	type ModelPricing,
	type ModelProfile,
	type ModelReasoning,
	type ReasoningEffort,
	type TokenPrices
} from '../../domain/model';
import { microUsdPerUsd, type MicroUsd } from '../../domain/money';

// A provider's `models.list` answer, in thinking's terms. The integrations contract shapes the
// answer (`{ models: ListedModel[] }`, prices in USD per million tokens, per request and per search in
// USD each), but it arrives here as `unknown`: thinking imports nothing from integrations. So each
// entry is read defensively. One that lacks what routing and budgets need (an id, a name, a maker, a
// context window, input and output prices, its modalities) is dropped, never guessed; a field of
// the wrong kind is left out; a capability group that is missing or malformed reads as unsupported,
// which keeps the model out of the list an owner picks from rather than letting it in on a guess.

type Entry = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Entry =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined =>
	typeof value === 'string' && value.length > 0 ? value : undefined;
const flag = (value: unknown): boolean | undefined =>
	typeof value === 'boolean' ? value : undefined;
const amount = (value: unknown): number | undefined =>
	typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
const count = (value: unknown): number | undefined =>
	typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
const texts = (value: unknown): string[] | undefined =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === 'string')
		: undefined;
const isEffort = (value: unknown): value is ReasoningEffort =>
	(reasoningEfforts as readonly unknown[]).includes(value);

/** Drops the keys whose value is undefined, so an absent field stays absent. */
function present<T extends object>(value: T): T {
	return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}

/** USD to micro-USD: per million tokens stays per million tokens; each stays each. */
const micro = (usd: number): MicroUsd => Math.round(usd * microUsdPerUsd);
const microOf = (value: unknown): MicroUsd | undefined => {
	const usd = amount(value);
	return usd === undefined ? undefined : micro(usd);
};

function tokenPrices(prices: Entry): TokenPrices | undefined {
	const input = microOf(prices.input);
	const output = microOf(prices.output);
	if (input === undefined || output === undefined) return undefined;
	return {
		input,
		output,
		cachedInput: microOf(prices.cachedInput) ?? input,
		cacheWrite: microOf(prices.cacheWrite) ?? input
	};
}

function pricingOf(prices: Entry): ModelPricing | undefined {
	const base = tokenPrices(prices);
	if (!base) return undefined;
	const long = isRecord(prices.longContext) ? prices.longContext : undefined;
	const above = long ? count(long.aboveInputTokens) : undefined;
	const longPrices = long ? tokenPrices(long) : undefined;
	return above !== undefined && longPrices
		? { ...base, longContext: { aboveInputTokens: above, ...longPrices } }
		: base;
}

function otherPricesOf(prices: Entry): ModelOtherPrices {
	return present({
		cacheWrite1h: microOf(prices.cacheWrite1h),
		reasoning: microOf(prices.reasoning),
		audioIn: microOf(prices.audioIn),
		audioOut: microOf(prices.audioOut),
		imageIn: microOf(prices.imageIn),
		imageOut: microOf(prices.imageOut),
		perRequest: microOf(prices.perRequestUsd),
		perSearch: microOf(prices.perSearchUsd)
	});
}

function reasoningOf(value: unknown): ModelReasoning {
	if (!isRecord(value) || value.supported !== true) return { supported: false };
	const efforts = Array.isArray(value.efforts) ? value.efforts.filter(isEffort) : undefined;
	return present({
		supported: true,
		mandatory: flag(value.mandatory),
		efforts,
		defaultEffort: isEffort(value.defaultEffort) ? value.defaultEffort : undefined,
		returnsText: flag(value.returnsText)
	});
}

function evidenceOf(value: unknown): ModelEvidence[] {
	if (!Array.isArray(value)) return [];
	return value.flatMap((item): ModelEvidence[] => {
		if (!isRecord(item)) return [];
		const source = text(item.source);
		const name = text(item.name);
		const figure =
			typeof item.value === 'number' && Number.isFinite(item.value) ? item.value : null;
		if (!source || !name || figure === null) return [];
		return [
			present({
				source,
				name,
				value: figure,
				rank: typeof item.rank === 'number' && Number.isFinite(item.rank) ? item.rank : undefined,
				category: text(item.category),
				general: item.general === true ? true : undefined
			})
		];
	});
}

function perRequestOf(value: unknown): Record<string, number> | undefined {
	if (!isRecord(value)) return undefined;
	const limits = Object.entries(value).filter(
		(entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1])
	);
	return limits.length > 0 ? Object.fromEntries(limits) : undefined;
}

/** One entry, or null when it lacks what routing and budgets need. */
function modelFrom(value: unknown, provider: string): ModelProfile | null {
	if (!isRecord(value)) return null;
	const id = text(value.id);
	const name = text(value.name);
	const maker = text(value.maker);
	const limits = isRecord(value.limits) ? value.limits : undefined;
	const contextWindow = limits ? count(limits.contextWindow) : undefined;
	const pricing = isRecord(value.prices) ? pricingOf(value.prices) : undefined;
	const modalities = isRecord(value.modalities) ? value.modalities : undefined;
	const input = modalities ? texts(modalities.input) : undefined;
	const output = modalities ? texts(modalities.output) : undefined;
	if (!id || !name || !maker || !contextWindow || !pricing || !input || !output) return null;

	const tools = isRecord(value.tools) && value.tools.supported === true ? value.tools : undefined;
	const search =
		isRecord(value.search) && value.search.supported === true ? value.search : undefined;
	const structure = isRecord(value.structure) ? value.structure : {};

	return present({
		id,
		version: text(value.version),
		name,
		provider,
		maker,
		description: text(value.description),
		released: text(value.released),
		retires: text(value.retires),
		knowledgeCutoff: text(value.knowledgeCutoff),
		openWeights: flag(value.openWeights),
		contextWindow,
		maxOutputTokens: count(limits?.maxOutputTokens) ?? contextWindow,
		perRequestLimits: perRequestOf(limits?.perRequest),
		modalities: { input, output },
		tools: tools
			? present({
					supported: true,
					forced: flag(tools.forced),
					parallel: flag(tools.parallel),
					strict: flag(tools.strict)
				})
			: { supported: false },
		search: search
			? present({ supported: true, options: flag(search.options) })
			: { supported: false },
		reasoning: reasoningOf(value.reasoning),
		structure: { schema: structure.schema === true, json: structure.json === true },
		sampling: texts(value.sampling) ?? [],
		pricing,
		otherPrices: isRecord(value.prices) ? otherPricesOf(value.prices) : {},
		moderated: flag(value.moderated),
		evidence: evidenceOf(value.evidence),
		source: value.source
	});
}

/**
 * The models in a `models.list` answer from `provider`, each entry read on its own (an unreadable
 * one is dropped; of two with one id, the first is kept). Null when the answer is not a list at all.
 * Every model the provider can converse with comes back; which an owner can pick is thinking's rule
 * (`isSelectable`), applied by the catalogue.
 */
export function modelsFromListing(value: unknown, provider: string): ModelProfile[] | null {
	if (!isRecord(value) || !Array.isArray(value.models)) return null;
	const seen = new Set<string>();
	const models: ModelProfile[] = [];
	for (const entry of value.models) {
		const model = modelFrom(entry, provider);
		if (!model || seen.has(model.id)) continue;
		seen.add(model.id);
		models.push(model);
	}
	return models;
}
