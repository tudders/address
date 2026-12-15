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
	InvalidSettingsError,
	listedModels,
	type ModelConnections,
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
// gateway, model list, ledger, budget, and prompt screen in memory; the model comes from the
// provider's own `models.list` on that key, and only the HTTP calls are the provider plug-in's.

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

/** The provider the evaluation's key is for: the app's own plug-in, as a connection would load it. */
export const evaluationProvider = 'openrouter';

/**
 * A key in hand, as thinking's model connections: `chat.converse` and `models.list` on the app's own
 * provider plug-in, with the same requests, reasoning, and cut-off check as the app, without sealed
 * keys or the AI Gateway. Never throws; failures come back as results thinking maps to refusals, as
 * in the app. It calls the global `fetch`, which a test stubs.
 */
export function keyConnections(
	apiKey: string,
	providerId = evaluationProvider,
	/** Called with every `chat.converse` answer as the provider gave it (recall R2's answer eval). */
	observe?: (call: ConverseCall) => void
): ModelConnections {
	const provider = createProviderLoader(() => undefined)(providerId);
	const context = (signal?: AbortSignal, onPartial?: (delta: string) => void) => ({
		organizationId,
		connectionId: 'evaluation-key',
		credentials: { apiKey },
		signal,
		onPartial
	});
	return {
		async converse({
			model,
			messages,
			tools,
			toolChoice,
			webSearch,
			maxTokens,
			reasoning,
			trace,
			price,
			signal,
			onPartial
		}) {
			const converse = (await provider).operations['chat.converse'];
			// As composition/thinking.ts sends it (recall R2): a loop's tools, the step's choice, and
			// web search go down only when given.
			const answer = await converse(context(signal, onPartial), {
				model,
				messages,
				...(tools && tools.length > 0 ? { tools } : {}),
				...(toolChoice ? { toolChoice } : {}),
				...(webSearch ? { webSearch } : {}),
				maxTokens,
				...(reasoning ? { reasoning } : {}),
				trace,
				price
			});
			observe?.({ task: trace.task, model, answer });
			return answer;
		},
		async listModels({ signal }) {
			const list = (await provider).operations['models.list'];
			const listed = await list(context(signal), {});
			return listed.ok ? { ...listed, provider: providerId } : listed;
		}
	};
}

/** One `chat.converse` call and what came back: the answer eval's record of each model call. */
export interface ConverseCall {
	readonly task: string;
	readonly model: string;
	readonly answer:
		| { readonly ok: true; readonly value: unknown }
		| { readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
}

/**
 * The model is not in the provider's list on this key, or not one an owner could pick; or the list
 * could not be read.
 */
export class UnlistedModelError extends Error {}

/**
 * A real model on a key: in-memory thinking with the real gateway and the provider's model list, the
 * agent's key chosen and the `extract` route set to `model`, and a daily budget of `budgetUsd`. The
 * model must be one the provider lists on the key and an owner could pick, exactly as in the app: no
 * other way in. Throws `UnlistedModelError` with thinking's own words when it is not.
 */
export async function keyedThink(options: {
	readonly apiKey: string;
	readonly model: string;
	readonly budgetUsd?: number;
	readonly connections?: ModelConnections;
}): Promise<Think> {
	const { thinking } = await keyedThinking({
		...options,
		routes: [{ task: 'extract', models: [options.model] }]
	});
	return (input) => thinking.think(input);
}

/** The evaluation's agent, as thinking's ledger and the answer eval's home know it. */
export const evaluationAgent = { organizationId, agentId, name: 'Scout' } as const;

/**
 * `keyedThink`'s thinking itself, with any routes (recall R2's answer eval routes `extract` and, or
 * not, `plan`): the key chosen, then the routes checked against that key's list. A task with no route
 * here takes the app's default route over the list, as an owner who chose nothing gets.
 */
export async function keyedThinking(options: {
	readonly apiKey: string;
	readonly routes: readonly { readonly task: string; readonly models: readonly string[] }[];
	readonly budgetUsd?: number;
	readonly connections?: ModelConnections;
}) {
	const connection = { connectionId: 'evaluation-key', label: 'Evaluation key' };
	const connections = options.connections ?? keyConnections(options.apiKey);
	// The provider's own list on this key, read once, as a key's list is kept for a run.
	const models = await listedModels(connections, { organizationId, sealed: 'in-memory' });
	if (!models)
		throw new UnlistedModelError("The model provider's list could not be read just now.");
	const thinking = createInMemoryThinking({
		rehearsal: false,
		connections,
		models,
		keys: {
			list: async () => [connection],
			seal: async () => ({ ...connection, sealed: 'in-memory' })
		}
	});
	const dailyBudgetMicroUsd = Math.round((options.budgetUsd ?? 5) * 1_000_000);
	// The key first, as an owner chooses it; then the routes, checked against that key's list.
	await thinking.changeSettings({
		scope,
		actor: owner,
		settings: { routes: [], dailyBudgetMicroUsd },
		connectionId: connection.connectionId
	});
	try {
		await thinking.changeSettings({
			scope,
			actor: owner,
			settings: {
				routes: options.routes.map((route) => ({ task: route.task, models: [...route.models] })),
				dailyBudgetMicroUsd
			}
		});
	} catch (cause) {
		if (cause instanceof InvalidSettingsError) throw new UnlistedModelError(cause.message);
		throw cause;
	}
	return { thinking, models, scope };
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
