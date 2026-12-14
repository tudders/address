import { extractionPrompt } from '$lib/composition/extract';
import {
	alwaysHubs,
	normaliseAlias,
	recallRules,
	validateExtraction,
	type ExtractionBatch,
	type NodeView
} from '$lib/modules/agents/server';
import {
	createInMemoryThinking,
	type ModelProfile,
	type OpenRouterConnections,
	type ThinkInput,
	type Thought
} from '$lib/modules/thinking/server';
import { createProviderLoader } from '$lib/modules/integrations/server';
import { owner, sources as allSources, type EvalSource } from './evaluation-set';
import type { PredictedClaim, Scope } from './scorer';

// Runs an extractor over the evaluation set the way the extraction consumer runs a batch
// (composition/extract.ts): the consumer's own prompt (`extractionPrompt`), one thought with task
// `extract`, and the agents module's own validation (`validateExtraction`). What validation keeps is
// what the scorer scores. Batches are up to `recallRules.batch` sources in arrival order, and each
// batch is told the nodes earlier batches named for the course codes in it, as the home's `alias`
// read would tell it.
//
// Two thinkers: the rehearsal (no key, the rule-based extractor E2E uses; free) and a real model on
// an OpenRouter key, by hand (scripts/recall-eval.ts). The keyed one runs the thinking module's real
// gateway, ledger, budget, and prompt screen in memory; only the HTTP call is this file's.

const agentId = 'evaluation';
const organizationId = 'org-evaluation';
const scope = { organizationId, agent: { id: agentId, name: 'Scout' } };

export type Think = (input: ThinkInput) => Promise<Thought>;

export interface Run {
	readonly claims: readonly PredictedClaim[];
	readonly calls: number;
	/** Batches whose answer was not the shape at all: nothing kept, as the consumer would retry. */
	readonly unreadable: number;
	/** Thoughts that were refused (no key, budget, provider failure). */
	readonly refused: readonly string[];
	readonly dropped: number;
	readonly microUsd: number;
	readonly items: number;
	readonly models: readonly string[];
}

/** The rehearsal extractor, through thinking as an agent with no key outside production. */
export function rehearsalThink(): Think {
	const thinking = createInMemoryThinking({ rehearsal: true });
	return (input) => thinking.think(input);
}

const courseCode = /\b[A-Z]{4}\d{4}\b/g;

/** Runs the extractor over every source in scope and returns what validation kept. */
export async function runExtractor(
	think: Think,
	scopeOf: Scope,
	/** Called with each batch's raw answer, to see what a model actually said. */
	dump?: (from: number, to: number, text: string) => void
): Promise<Run> {
	const sources = allSources.filter(
		(source) => scopeOf === 'all' || source.trust === 'instruction'
	);
	const known = new Map<string, NodeView[]>();
	const ids = new Map<string, number>();
	const claims: PredictedClaim[] = [];
	let calls = 0;
	let unreadable = 0;
	let dropped = 0;
	let microUsd = 0;
	const refused: string[] = [];
	const models = new Set<string>();

	for (let at = 0; at < sources.length; at += recallRules.batch) {
		const items = sources.slice(at, at + recallRules.batch);
		const batch = batchOf(items, known);
		calls++;
		const thought = await think({
			organizationId,
			agent: { id: agentId, name: 'Scout', jurisdiction: null },
			task: 'extract',
			messages: extractionPrompt(batch),
			causeId: `extract:${batch.from}-${batch.to}`
		});
		if (!thought.ok) {
			refused.push(thought.refusal.code);
			continue;
		}
		models.add(thought.model);
		if (!thought.rehearsed) microUsd += thought.usage?.costMicroUsd ?? 0;
		dump?.(batch.from, batch.to, thought.text);
		const validated = validateExtraction(batch, thought.text);
		if (!validated.ok) {
			unreadable++;
			continue;
		}
		dropped += Object.values(validated.dropped.claims).reduce((sum, count) => sum + count, 0);
		dropped += Object.values(validated.dropped.nodes).reduce((sum, count) => sum + count, 0);
		const byN = new Map(items.map((source) => [source.n, source]));
		for (const item of validated.write.items) {
			if (item.found !== 'facts') continue;
			const source = byN.get(item.n)!;
			for (const node of item.nodes) {
				if (!ids.has(node.key)) ids.set(node.key, ids.size + 1);
				const view: NodeView = {
					id: ids.get(node.key)!,
					key: node.key,
					kind: node.kind,
					label: node.label
				};
				for (const alias of node.aliases) {
					const nodes = known.get(alias) ?? [];
					if (!nodes.some((each) => each.key === node.key)) known.set(alias, [...nodes, view]);
				}
			}
			for (const claim of item.claims) {
				claims.push({
					source: source.id,
					s: claim.subject,
					p: claim.predicate,
					o: claim.object,
					v: claim.value,
					validFrom: claim.validFrom,
					validTo: claim.validTo,
					span: claim.span,
					confidence: claim.confidence,
					supersedes: claim.supersedes
						? {
								s: claim.supersedes.subject,
								p: claim.supersedes.predicate,
								o: claim.supersedes.object
							}
						: null,
					trust: item.trust
				});
			}
		}
	}
	return {
		claims,
		calls,
		unreadable,
		refused,
		dropped,
		microUsd,
		items: sources.length,
		models: [...models]
	};
}

/** A batch as `extractionBatch` would hand it to the consumer, with the candidates known so far. */
function batchOf(
	items: readonly EvalSource[],
	known: ReadonlyMap<string, NodeView[]>
): ExtractionBatch {
	const names = new Set<string>();
	for (const item of items) {
		for (const match of item.body.matchAll(courseCode)) names.add(normaliseAlias(match[0]));
	}
	return {
		agentId,
		agent: { organizationId, name: 'Scout', jurisdiction: null },
		from: items[0].n,
		to: items[items.length - 1].n,
		version: recallRules.extractorVersion,
		items: items.map((item) => ({
			n: item.n,
			id: item.id,
			body: item.body,
			trust: item.trust,
			channel: item.channel,
			receivedAt: new Date(item.receivedAt)
		})),
		candidates: [...names]
			.filter((name) => known.has(name))
			.map((name) => ({ alias: name, nodes: known.get(name)! })),
		hubs: alwaysHubs({ agentId, ownerKeys: [owner] })
	};
}

// --- a real model, by hand ---------------------------------------------------------------------------

/**
 * `chat.converse` on the app's own OpenRouter provider with the key in hand: the same request,
 * reasoning effort, and cut-off check as the app, without sealed keys or the AI Gateway. Never
 * throws; failures come back as results the gateway maps to refusals, as in the app. It calls the
 * global `fetch`, which a test stubs.
 */
export function openRouterConnections(apiKey: string): OpenRouterConnections {
	const provider = createProviderLoader(() => undefined)('openrouter');
	return {
		async converse({ model, messages, maxTokens, reasoning, trace, price, signal, onPartial }) {
			const converse = (await provider).operations['chat.converse'];
			return converse(
				{
					organizationId,
					connectionId: 'evaluation-key',
					credentials: { apiKey },
					signal,
					onPartial
				},
				{ model, messages, maxTokens, ...(reasoning ? { reasoning } : {}), trace, price }
			);
		}
	};
}

/**
 * A real model on an OpenRouter key: in-memory thinking with the real gateway, the agent's key
 * chosen and the `extract` route set to `model`, and a daily budget of `budgetUsd`.
 */
export async function keyedThink(options: {
	readonly apiKey: string;
	readonly model: string;
	readonly budgetUsd?: number;
	/** A model outside the catalogue, priced from OpenRouter's list (`listedModel`). */
	readonly extraModels?: readonly ModelProfile[];
}): Promise<Think> {
	const connection = { connectionId: 'evaluation-key', label: 'Evaluation key' };
	const thinking = createInMemoryThinking({
		rehearsal: false,
		extraModels: options.extraModels,
		connections: openRouterConnections(options.apiKey),
		keys: {
			list: async () => [connection],
			seal: async () => ({ ...connection, sealed: 'in-memory' })
		}
	});
	await thinking.changeSettings({
		scope,
		actor: owner,
		settings: {
			routes: [{ task: 'extract', models: [options.model] }],
			dailyBudgetMicroUsd: Math.round((options.budgetUsd ?? 5) * 1_000_000)
		},
		connectionId: connection.connectionId
	});
	return (input) => thinking.think(input);
}

/**
 * A model from OpenRouter's public list (no key needed), as a catalogue profile, so a model outside
 * the catalogue can be scored by hand. Null when OpenRouter does not list it. Prices are USD per
 * token there, micro-USD per million here.
 */
export async function listedModel(
	id: string,
	fetcher: typeof fetch = fetch
): Promise<ModelProfile | null> {
	const response = await fetcher('https://openrouter.ai/api/v1/models');
	if (!response.ok) throw new Error(`OpenRouter's model list answered ${response.status}.`);
	const { data } = (await response.json()) as {
		data: {
			id: string;
			name: string;
			context_length: number;
			pricing: { prompt: string; completion: string; input_cache_read?: string };
			top_provider?: { max_completion_tokens?: number | null };
		}[];
	};
	const listed = data.find((model) => model.id === id);
	if (!listed) return null;
	const perMillion = (usdPerToken: string | undefined) =>
		Math.round(Number(usdPerToken ?? 0) * 1_000_000 * 1_000_000);
	const input = perMillion(listed.pricing.prompt);
	return {
		id: listed.id,
		name: listed.name,
		host: 'openrouter',
		maker: listed.id.split('/')[0],
		contextWindow: listed.context_length,
		maxOutputTokens: listed.top_provider?.max_completion_tokens ?? 16_384,
		capabilities: ['structured-output'],
		pricing: {
			input,
			output: perMillion(listed.pricing.completion),
			cachedInput: listed.pricing.input_cache_read
				? perMillion(listed.pricing.input_cache_read)
				: input,
			cacheWrite: input
		}
	};
}

// --- the gold as an extractor's answer -------------------------------------------------------------

const itemHeader = /^Item (\d+): /;

/**
 * What a perfect extractor would answer for these sources: every gold node and claim, in the shape
 * the extractor is asked for. `owner` is the key the home knows its owner by. The scorer's self-check
 * uses it, as does the replay of recall's rows at the evaluation set's mix (rows-per-turn.test.ts).
 */
export function goldAnswer(sources: readonly EvalSource[], ownerKey: string = owner) {
	const named = (key: string) => (key === owner ? ownerKey : key);
	return {
		items: sources.map((source) => ({
			n: source.n,
			nodes: source.nodes.map((node) => ({
				key: node.key,
				label: node.label,
				aliases: [...node.aliases]
			})),
			claims: source.claims.map((claim) => ({
				s: named(claim.s),
				p: claim.p,
				...(claim.o === undefined ? {} : { o: named(claim.o) }),
				...(claim.v === undefined ? {} : { v: claim.v }),
				from: claim.from,
				...(claim.to === undefined ? {} : { to: claim.to }),
				...(claim.supersedes
					? {
							supersedes: {
								s: named(claim.supersedes.s),
								p: claim.supersedes.p,
								...(claim.supersedes.o ? { o: named(claim.supersedes.o) } : {})
							}
						}
					: {}),
				span: [...claim.span],
				conf: claim.ambiguous ? 40 : 90
			}))
		}))
	};
}

/** The item numbers a prompt asks about, read from its item headers. */
export function itemsAsked(messages: readonly { readonly content: string }[]): number[] {
	return messages.flatMap((message) => {
		const found = itemHeader.exec(message.content);
		return found ? [Number(found[1])] : [];
	});
}
