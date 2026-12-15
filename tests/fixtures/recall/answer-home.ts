import { createHash } from 'node:crypto';

import { consumeExtraction } from '$lib/composition/extract';
import { consumeTurn, type TurnPorts } from '$lib/composition/turns';
import { AgentStore, type AgentStorage } from '$lib/modules/agents/adapters/cloudflare/agent-store';
import { deliverOutbox } from '$lib/modules/agents/adapters/cloudflare/deliver-outbox';
import { memoryStorage } from '$lib/modules/agents/adapters/cloudflare/memory-storage.testing';
import { queueExtract } from '$lib/modules/agents/adapters/cloudflare/queue-extract';
import { loadFixture } from '$lib/modules/agents/adapters/cloudflare/recall-fixture.testing';
import type {
	ExtractHomes,
	ExtractPointer,
	RecallFixtureOptions,
	ToolAnswer,
	TurnHomes,
	TurnRecall
} from '$lib/modules/agents/server';
import type { ItemDraft } from '$lib/modules/agents/domain/item';
import type { ThinkInput, Thought } from '$lib/modules/thinking/server';
import { owner, sources as allSources, type EvalSource } from './evaluation-set';

// Recall R2's answer evaluation (features/agents/recall, plan "R2", gate 7): a home holding the
// evaluation set, remembered by a real extractor, asked each question through the turn a member's
// chat message gets. Everything on the path is the app's own: the home is the real `AgentStore` on
// Node's SQLite (as the store tests run it), its alarm hands batches to the real extraction consumer
// (`consumeExtraction`), and a question is one `consumeTurn`, so the loop, the tools offered, the
// executor (`turn-tools.ts`), web search, the caps, and the reply are exactly a turn's. Only the
// edges are stand-ins: no forums exist (the set's forums are words in mail, never places), no meter
// is written, and the model is thinking's real gateway on a key (`run.ts`).
//
// How the set arrives: the owner's chat as chat messages, each answered "Noted." as a turn would
// settle it; everything else as mail, the owner's as an instruction and the rest as content, with
// mail from others switched on first (decision 11 is over the extraction at scope `all`). The alarm
// hands everything up to the set's lag cut-off to extraction; the last source arrives after, so
// only `tail` can find it. Then five short exchanges ("Thanks!" / "You're welcome."), so the
// question's recent conversation holds none of the set's facts and it must look them up, and then
// the question. Each question gets a fresh home built the same way (no model call: the extraction
// answers are kept by prompt, `ExtractionCache`), so no question sees another's answer.

export const answerAgent = { organizationId: 'org-evaluation', agentId: 'evaluation' } as const;
const ownerMail = 'person:owner@student.example.edu';
const bornAt = new Date(Date.UTC(2026, 4, 1));

export type Think = (input: ThinkInput) => Promise<Thought>;

/** One recall call of a question's turn: what it asked, what came back, what it read. */
export interface RecalledCall {
	readonly call: unknown;
	readonly answer: ToolAnswer;
	/** Statements the call ran (for the workerd replay of rows read). */
	readonly statements: readonly LoggedSql[];
}

export interface LoggedSql {
	readonly q: string;
	readonly b: (string | number | null)[];
}

type Entry = ({ t: 'sql' } & LoggedSql) | { t: 'begin' } | { t: 'commit' } | { t: 'rollback' };

/** A store on Node's SQLite whose every statement is logged, for a workerd replay of rows read. */
function loggedStorage(): AgentStorage & { log: Entry[] } {
	const inner = memoryStorage();
	const log: Entry[] = [];
	return {
		log,
		sql: {
			exec(query: string, ...bindings: (string | number | null)[]) {
				log.push({ t: 'sql', q: query, b: bindings });
				return inner.sql.exec(query, ...bindings);
			},
			get databaseSize() {
				return inner.sql.databaseSize;
			}
		} as AgentStorage['sql'],
		transactionSync<T>(closure: () => T): T {
			log.push({ t: 'begin' });
			try {
				const result = inner.transactionSync(closure);
				log.push({ t: 'commit' });
				return result;
			} catch (error) {
				log.push({ t: 'rollback' });
				throw error;
			}
		}
	};
}

function birthOf(agentId: string, organizationId: string) {
	return {
		agentId,
		name: 'Scout',
		purpose: 'Keep track of my university courses, deadlines, and mail.',
		owner: { organizationId, bornBy: owner, jurisdiction: null },
		actor: owner,
		bornAt,
		ownerAddress: {
			id: 'addr-owner',
			localPart: 'scout.0000000000000000',
			givenTo: owner,
			label: 'Owner',
			policy: { accept: 'anyone' as const },
			until: null,
			actor: owner,
			at: bornAt
		}
	};
}

// --- extraction, kept --------------------------------------------------------------------------------

/** A real extractor's answers, by the hash of the prompt it was asked: replayed without a call. */
export interface ExtractionCache {
	readonly model: string | null;
	readonly answers: Record<string, { readonly text: string; readonly microUsd: number }>;
}

const promptKey = (input: ThinkInput) =>
	createHash('sha256').update(JSON.stringify(input.messages)).digest('hex').slice(0, 32);

/**
 * `think` for extraction: the kept answer when this prompt was asked before, else `live` (and the
 * answer is kept). With no `live`, a prompt never asked is an error: the cache must be whole.
 */
export function cachedExtraction(
	cache: { model: string | null; answers: ExtractionCache['answers'] },
	live: Think | null
): Think & { readonly calls: number; readonly microUsd: number } {
	let calls = 0;
	let microUsd = 0;
	const think = async (input: ThinkInput): Promise<Thought> => {
		const key = promptKey(input);
		const kept = cache.answers[key];
		if (kept) {
			return {
				ok: true,
				text: kept.text,
				model: cache.model ?? 'kept',
				usage: null,
				attempts: 1,
				rehearsed: true,
				screening: [],
				toolCalls: [],
				citations: [],
				searches: 0,
				meter: { ledgerRowsWritten: 0, ledgerBytes: 0, ledgerCalls: 0 },
				steps: 1
			} as Thought;
		}
		if (!live) throw new Error(`No kept extraction for ${input.causeId}; run with a key.`);
		const thought = await live(input);
		calls++;
		if (thought.ok) {
			const cost = thought.usage?.costMicroUsd ?? 0;
			microUsd += cost;
			cache.model = thought.model;
			cache.answers[key] = { text: thought.text, microUsd: cost };
		}
		return thought;
	};
	// Getters, not values: `Object.assign` would copy today's 0.
	return Object.defineProperties(think, {
		calls: { get: () => calls },
		microUsd: { get: () => microUsd }
	}) as Think & { readonly calls: number; readonly microUsd: number };
}

// --- the home ----------------------------------------------------------------------------------------

export interface AnswerHome {
	readonly store: AgentStore;
	readonly storage: AgentStorage & { log: Entry[] };
	/** Item id → the evaluation source it holds. */
	readonly sourceOf: ReadonlyMap<string, string>;
	readonly agentId: string;
	/** When the question is asked: an hour after the home's last message. Also the turn's "today". */
	readonly askAt: Date;
}

function draftOf(source: EvalSource): ItemDraft {
	return {
		channel: 'email',
		locale: `email:${source.id}`,
		author: source.author,
		trust: source.trust,
		subject: source.subject,
		body: source.body,
		contentHash: `sha256:${source.id}`,
		externalId: `<${source.id}@evaluation.example>`,
		attachments: [],
		meta: null,
		edges: []
	};
}

/** Runs the alarm: hands every waiting item on, and extracts each batch with `think`. */
async function extractAll(store: AgentStore, think: Think, now: () => Date): Promise<number> {
	const sent: ExtractPointer[] = [];
	await deliverOutbox(store, {
		directory: { project: async () => {} },
		turns: { begin: async () => null, act: async () => {} },
		interpreter: queueExtract({ send: async (pointer) => void sent.push(pointer) }),
		handOnDelayMs: 0,
		now
	});
	const homes: ExtractHomes = {
		extractionBatch: async (pointer) => store.extractionBatch(pointer),
		recordExtraction: async (_agentId, write) => store.recordExtraction(write),
		extractionRefused: async () => {}
	};
	for (const pointer of sent) {
		const outcome = await consumeExtraction(
			{ homes, think, meters: { recall: () => {} }, now },
			pointer,
			{ attempt: 1, final: true }
		);
		if (outcome === 'refused' || outcome === 'failed') {
			throw new Error(`Extraction of ${pointer.from}-${pointer.to} was ${outcome}.`);
		}
	}
	return sent.length;
}

async function chat(store: AgentStore, body: string, at: Date, reply: string): Promise<string> {
	const sent = await store.post({
		draft: { body, clientId: `c-${at.getTime()}-${body.length}` },
		author: owner,
		trust: 'instruction',
		at
	});
	if (!sent || sent === 'conflict') throw new Error('expected a stored message');
	await store.settle(
		sent.message.id,
		{ kind: 'answered', body: reply },
		new Date(at.getTime() + 60_000)
	);
	return sent.message.id;
}

/**
 * The evaluation set's home, remembered through the lag cut-off by `extract`. `sources` defaults to
 * the whole set; the last one always arrives after extraction (the lag case).
 */
export async function evaluationHome(
	extract: Think,
	options: { readonly sources?: readonly EvalSource[] } = {}
): Promise<AnswerHome> {
	const sources = [...(options.sources ?? allSources)].sort((a, b) => a.n - b.n);
	const storage = loggedStorage();
	let ids = 0;
	const store = new AgentStore(storage, () => `id-${String(++ids).padStart(6, '0')}`);
	store.migrate();
	const { agentId, organizationId } = answerAgent;
	await store.birth(birthOf(agentId, organizationId));
	store.changeRecall({ content: { email: true } }, owner, bornAt);

	const sourceOf = new Map<string, string>();
	let clock = bornAt.getTime();
	const arrive = async (source: EvalSource) => {
		const at = new Date(source.receivedAt);
		clock = Math.max(clock, at.getTime());
		if (source.channel === 'chat') {
			sourceOf.set(await chat(store, source.body, at, 'Noted.'), source.id);
			return;
		}
		const arrived = await store.arrive({
			draft: {
				...draftOf(source),
				author: source.kind === 'owner-mail' ? ownerMail : source.author
			},
			at
		});
		if (!arrived || arrived.duplicate) throw new Error(`expected ${source.id} to be stored`);
		sourceOf.set(arrived.item.id, source.id);
	};
	const now = () => new Date(clock);

	const last = sources.at(-1)!;
	for (const source of sources.slice(0, -1)) await arrive(source);
	await extractAll(store, extract, now);
	await arrive(last);
	// Five exchanges after the set: the question's recent conversation is these, never a fact.
	for (let i = 0; i < 5; i++) {
		await chat(store, 'Thanks!', new Date(clock + (i + 1) * 3_600_000), "You're welcome.");
	}
	return { store, storage, sourceOf, agentId, askAt: new Date(clock + 6 * 3_600_000) };
}

/** R1's 1,000-item fixture (`recall-fixture.testing.ts`) in a home, loaded as the test route does. */
export async function fixtureHome(options: RecallFixtureOptions = {}): Promise<AnswerHome> {
	const storage = loggedStorage();
	let ids = 0;
	const store = new AgentStore(storage, () => `id-${String(++ids).padStart(6, '0')}`);
	store.migrate();
	const { agentId, organizationId } = answerAgent;
	await store.birth(birthOf(agentId, organizationId));
	const loaded = await store.loadRecallFixture({ challengeBy: 'agent', ...options }, loadFixture);
	if (!loaded) throw new Error('The fixture home has no owner.');
	// The fixture's newest item is late November 2026.
	return { store, storage, sourceOf: new Map(), agentId, askAt: new Date(Date.UTC(2026, 11, 1)) };
}

// --- a question ----------------------------------------------------------------------------------------

export interface Asked {
	/** The stored reply, as the member would read it (with its web sources). */
	readonly reply: string;
	readonly outcome: 'answered' | 'refused' | 'action' | 'none';
	readonly recall: TurnRecall | null;
	readonly calls: readonly RecalledCall[];
	readonly tainted: boolean;
	/** The length of the home's statement log before the question: its build, for the replay. */
	readonly built: number;
}

/** Asks one question as the owner's chat message, and runs its turn as the consumer would. */
export async function ask(home: AnswerHome, question: string, think: Think): Promise<Asked> {
	const { store, storage } = home;
	const at = home.askAt;
	const built = storage.log.length;
	const sent = await store.post({
		draft: { body: question, clientId: `question-${at.getTime()}` },
		author: owner,
		trust: 'instruction',
		at
	});
	if (!sent || sent === 'conflict') throw new Error('expected the question stored');
	const messageId = sent.message.id;

	const calls: RecalledCall[] = [];
	let reply = '';
	let outcome: Asked['outcome'] = 'none';
	let recall: TurnRecall | null = null;
	let tainted = false;
	const homes: TurnHomes = {
		turnContext: async (_agentId, id, attempt) => {
			const context = store.turnContext(id, attempt);
			return context && { ...context, live: false };
		},
		actionContext: async (_agentId, actionId) => store.actionContext(actionId),
		recall: async (_agentId, _turnId, call) => {
			const from = storage.log.length;
			const reply = store.recallAnswer(call);
			if (reply) {
				const statements = storage.log
					.slice(from)
					.flatMap((entry) => (entry.t === 'sql' ? [{ q: entry.q, b: entry.b }] : []));
				calls.push({ call, answer: reply.answer, statements });
			}
			return reply;
		},
		recordRead: async (_agentId, read) => store.recordRead(read),
		propose: async (_agentId, id, proposals, taint, extras) => {
			outcome = 'action';
			tainted = taint;
			recall = extras?.recall ?? null;
			return await store.propose(id, proposals, taint, at, extras ?? null);
		},
		complete: async (_agentId, actionId, done, say, summary) =>
			await store.complete(actionId, done, say, at, summary ?? null),
		settle: async (_agentId, id, settled, notes) => {
			if (settled.kind === 'answered') {
				reply = settled.body;
				outcome = 'answered';
			} else {
				reply = settled.reason;
				outcome = 'refused';
			}
			recall = notes?.recall ?? null;
			tainted = notes?.tainted ?? false;
			return await store.settle(id, settled, at, notes ?? null);
		},
		stream: async () => ({ watching: 0 })
	};
	const noPlace = { ok: false as const, reason: 'no_place' as const };
	const ports: TurnPorts = {
		homes,
		think,
		places: {
			resolve: async () => null,
			createForum: async () => noPlace,
			post: async () => noPlace,
			readThread: async () => noPlace,
			listThreads: async () => noPlace
		},
		memberships: {
			roleOf: async () => 'owner',
			isMemberAddress: async () => true
		},
		mayApprove: () => true,
		meters: { interaction: () => {}, security: () => {}, live: () => {}, recall: () => {} },
		now: () => at
	};
	await consumeTurn(
		ports,
		{ v: 1, kind: 'turn', agentId: home.agentId, messageId, homeRows: 0 },
		{ attempt: 1, final: true }
	);
	return { reply, outcome, recall, calls, tainted, built };
}
