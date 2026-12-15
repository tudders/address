import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AgentStore, type AgentStorage } from '$lib/modules/agents/adapters/cloudflare/agent-store';
import { deliverOutbox } from '$lib/modules/agents/adapters/cloudflare/deliver-outbox';
import { newHookSecret, signV1 } from '$lib/modules/agents/adapters/cloudflare/hook-signature';
import { memoryStorage as homeMemory } from '$lib/modules/agents/adapters/cloudflare/memory-storage.testing';
import { queueExtract } from '$lib/modules/agents/adapters/cloudflare/queue-extract';
import { validateExtraction, type ExtractionAnswer } from '$lib/modules/agents/domain/recall';
import type { RecallCall } from '$lib/modules/agents/domain/turn-tools';
import type { ExtractPointer } from '$lib/modules/agents/ports/extract-homes';
import { placeIdOf, type PlaceKey } from '$lib/modules/agents/domain/action';
import { inboxRules, type ItemDraft } from '$lib/modules/agents/domain/item';
import type { ActorKey } from '$lib/modules/places/domain/place';
import { PlaceStore, type PlaceStorage } from '$lib/modules/places/adapters/cloudflare/place-store';
import { LedgerStore } from '$lib/modules/thinking/adapters/cloudflare/ledger-store';
import { memoryStorage as sqlMemory } from '$lib/modules/thinking/adapters/cloudflare/memory-storage';
import { RollupStore } from '$lib/modules/thinking/adapters/cloudflare/rollup-store';
import type { SqlStorage } from '$lib/modules/thinking/adapters/cloudflare/sql';
import type { LedgerScope } from '$lib/modules/thinking/domain/agent';
import type { ModelProfile } from '$lib/modules/thinking/domain/model';
import { aModel } from '$lib/modules/thinking/domain/model.testing';

// The scan guard: proof that no Durable Object query reads more rows as an object's history grows
// (docs/architecture/scan-budget.md). A Durable Object is single-threaded, so one statement that
// walks an agent's whole history stalls that agent for as long as the walk takes, on every call.
//
// Method, reusing `rows-per-turn.test.ts`'s harness: every store runs on Node's SQLite with every
// statement recorded, and the recording is replayed, statement for statement, inside a
// SQLite-backed Durable Object in Miniflare (workerd). There each statement's cursor reports
// `rowsRead` (what the platform bills and what the object spends its time on), and the same
// statement, with the same bindings, is run under `EXPLAIN QUERY PLAN` first.
//
// History is seeded through the real write paths: a template of about 1,000 history rows per
// object (chat turns, mail from many senders in threads, owner mail, webhooks, actions and
// approvals; ledger usage; rollup reports; forum posts). The 100,000-row size is that same template
// followed by 99 copies of it, made in SQL from the template's own rows, each copy with its ids
// suffixed and its times shifted one template-span later, so every copied row has exactly the
// shape, keys, indexes, triggers and full-text entries its real write made. The guard then runs
// every operation in the inventory at both sizes and fails when
//
//   - a statement's plan has `SCAN <growing table>` with no index, or walks an index with no
//     LIMIT to stop it; or
//   - an operation reads more than `bounded` allows at 100k against what it read at 1k, or, for an
//     inbox page whose filter finds little (`capped`), more than its fixed read cap.
//
// Known offenders are listed below with their measured numbers. The guard holds them to those
// numbers (they may not get worse), and fails when one is fixed, so the list stays exact.

// --- the replay object -------------------------------------------------------------------------

type SqlValue = string | number | null;
type Entry =
	{ t: 'sql'; q: string; b: SqlValue[] } | { t: 'begin' } | { t: 'commit' } | { t: 'rollback' };

const replayWorker = `
export class Replay {
	constructor(state) { this.storage = state.storage; }
	async fetch(request) {
		const { log, measure } = await request.json();
		const sql = this.storage.sql;
		const out = [];
		let i = 0;
		const run = () => {
			while (i < log.length) {
				const entry = log[i++];
				if (entry.t === 'begin') { this.storage.transactionSync(run); continue; }
				if (entry.t === 'commit') return;
				if (entry.t === 'rollback') throw new Error('a recorded transaction rolled back');
				let plan = null;
				if (measure && /^\\s*(SELECT|WITH|UPDATE|DELETE|INSERT)\\b/i.test(entry.q)) {
					try {
						plan = sql.exec('EXPLAIN QUERY PLAN ' + entry.q, ...entry.b).toArray().map((row) => row.detail);
					} catch (error) {
						plan = ['EXPLAIN failed: ' + error.message];
					}
				}
				const cursor = sql.exec(entry.q, ...entry.b);
				cursor.toArray();
				if (measure) out.push({ read: cursor.rowsRead, written: cursor.rowsWritten, plan });
			}
		};
		run();
		return Response.json(out);
	}
}
export default {
	async fetch(request, env) {
		const name = new URL(request.url).pathname.slice(1);
		return env.REPLAY.get(env.REPLAY.idFromName(name)).fetch(request);
	}
};
`;

let miniflare: Miniflare;

/** Storage over Node's SQLite that records every statement for replay. */
function recording<S extends AgentStorage | SqlStorage>(inner: S): S & { log: Entry[] } {
	const log: Entry[] = [];
	return {
		log,
		sql: {
			exec(query: string, ...bindings: SqlValue[]) {
				log.push({ t: 'sql', q: query, b: bindings });
				return inner.sql.exec(query, ...bindings);
			},
			get databaseSize() {
				return inner.sql.databaseSize;
			}
		},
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
	} as unknown as S & { log: Entry[] };
}

interface Statement {
	readonly sql: string;
	readonly read: number;
	readonly written: number;
	readonly plan: readonly string[];
}

interface Measured {
	readonly op: string;
	readonly statements: readonly Statement[];
	readonly read: number;
}

/** One statement as a report prints it: whitespace collapsed. */
const oneLine = (query: string) => query.replace(/\s+/g, ' ').trim();

/**
 * One object's recording, replayed into its own Durable Object as it goes. `op` runs a piece of
 * work as one measured operation; everything else (seeding, setup) is replayed unmeasured.
 */
class Bench {
	private static made = 0;
	private readonly name = `scan-${++Bench.made}`;
	private flushed = 0;
	readonly ops: Measured[] = [];

	constructor(readonly storage: ReturnType<typeof recording>) {}

	private async flush(measure: boolean): Promise<Statement[]> {
		const entries = this.storage.log.slice(this.flushed);
		this.flushed = this.storage.log.length;
		// Requests of a few thousand entries, split only between transactions.
		const chunks: Entry[][] = [];
		let chunk: Entry[] = [];
		let depth = 0;
		for (const entry of entries) {
			chunk.push(entry);
			if (entry.t === 'begin') depth++;
			if (entry.t === 'commit' || entry.t === 'rollback') depth--;
			if (depth === 0 && chunk.length >= 4000) {
				chunks.push(chunk);
				chunk = [];
			}
		}
		if (chunk.length > 0) chunks.push(chunk);
		const statements: Statement[] = [];
		for (const part of chunks) {
			const response = await miniflare.dispatchFetch(`http://replay/${this.name}`, {
				method: 'POST',
				body: JSON.stringify({ log: part, measure })
			});
			if (!response.ok) throw new Error(`replay failed: ${await response.text()}`);
			const out = (await response.json()) as { read: number; written: number; plan: string[] }[];
			if (!measure) continue;
			const sqls = part.filter((entry) => entry.t === 'sql');
			out.forEach((row, index) =>
				statements.push({
					sql: oneLine(sqls[index].q),
					read: row.read,
					written: row.written,
					plan: row.plan ?? []
				})
			);
		}
		return statements;
	}

	/** Replays whatever ran since the last replay, unmeasured. */
	sync(): Promise<unknown> {
		return this.flush(false);
	}

	async op<T>(op: string, work: () => T | Promise<T>): Promise<T> {
		await this.flush(false);
		const result = await work();
		const statements = await this.flush(true);
		this.ops.push({
			op,
			statements,
			read: statements.reduce((sum, statement) => sum + statement.read, 0)
		});
		return result;
	}

	/** Runs seed SQL on the Node mirror and replays it into the object. */
	async seed(...queries: string[]): Promise<void> {
		for (const query of queries) this.storage.sql.exec(query);
		await this.flush(false);
	}

	count(table: string, where = ''): number {
		const [row] = this.storage.sql
			.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} ${where}`)
			.toArray();
		return Number(row.n);
	}
}

// --- plans ---------------------------------------------------------------------------------------

/**
 * Tables that grow with history, per store. A plan that touches one must SEARCH it by an index, or
 * walk an index under a LIMIT.
 */
const growing = new Set([
	// AgentHome
	'item',
	'item_fts',
	'receipt',
	'edge',
	'entity',
	'action',
	'approval',
	// AgentHome, recall (R1)
	'claim',
	'alias',
	'extraction',
	'day_n',
	'mention',
	'read_ptr',
	// ThinkingLedger and ThinkingRollup
	'usage',
	'daily_total',
	'agent_day',
	// ThinkingRollup: one row per agent in the organisation, read whole (a known ceiling, below)
	'agent',
	// PlaceHome
	'thread',
	'post'
]);

/**
 * Tables that never grow with history, so a scan of one reads a handful of rows. Each has a reason.
 */
const tinyTables: Record<string, string> = {
	meta: 'schema version and two watermarks: a fixed handful of keys',
	sqlite_master: 'the schema: a fixed number of entries',
	profile: 'AgentHome: one row, the agent',
	outbox: 'AgentHome: undelivered listings and granted actions, deleted once handed on',
	secret: 'AgentHome: one pre-stage-7 webhook secret at most',
	mail_address: 'AgentHome: one row per address an owner issued, keyset-paged; owner actions only',
	hook: 'AgentHome: one row per hook an owner issued, keyset-paged; owner actions only',
	settings: 'ThinkingLedger: one row (id = 1)',
	owner: 'ThinkingLedger and ThinkingRollup: one row (id = 1)',
	pending_report: 'ThinkingLedger: days changed since the last report, cleared a moment later',
	reservation:
		'ThinkingLedger: calls in flight, deleted on settle; an abandoned one is pruned after an hour',
	place: 'PlaceHome: one row (singleton = 1)'
};

const notAlias = new Set([
	'where',
	'join',
	'on',
	'order',
	'group',
	'limit',
	'left',
	'inner',
	'cross',
	'using',
	'set',
	'values',
	'union',
	'select',
	'as',
	'natural',
	'indexed',
	'returning',
	'default'
]);

/** Which table each name in a plan stands for: itself, or the table an alias names. */
function aliases(query: string): Map<string, string> {
	const map = new Map<string, string>();
	const words = query.toLowerCase().match(/\w+/g) ?? [];
	words.forEach((word, index) => {
		if (!['from', 'join', 'update', 'into'].includes(word)) return;
		const table = words[index + 1];
		if (!table || notAlias.has(table)) return;
		map.set(table, table);
		const alias = words[index + 2] === 'as' ? words[index + 3] : words[index + 2];
		if (alias && !notAlias.has(alias)) map.set(alias, table);
	});
	return map;
}

/**
 * The common table expressions a statement names (`WITH [RECURSIVE] k(...) AS (...)`): rows the
 * statement makes itself, whose reads of real tables the plan shows separately.
 */
function commonTables(query: string): Set<string> {
	const names = new Set<string>();
	const head = /\bWITH(?:\s+RECURSIVE)?\s+(\w+)/i.exec(query);
	if (head) names.add(head[1].toLowerCase());
	for (const match of query.matchAll(/\)\s*,\s*(\w+)\s*(?:\([^)]*\))?\s+AS\s*\(/gi)) {
		names.add(match[1].toLowerCase());
	}
	return names;
}

type Access = 'search' | 'walk' | 'scan' | 'fts';

/**
 * How a statement reaches each growing table, from its plan. SQLite prints a walk in rowid order as
 * a bare `SCAN x`, so a bare SCAN under a LIMIT with no sort (no temp B-tree for the ORDER BY) is an
 * ordered walk that stops at the limit, like `SCAN x USING INDEX`. Whether its filter makes it read
 * far past the limit is what rows read shows.
 */
function accesses(statement: Statement): { table: string; access: Access; detail: string }[] {
	const names = aliases(statement.sql);
	const ordered =
		/\bLIMIT\b/i.test(statement.sql) &&
		!statement.plan.some((detail) => detail.startsWith('USE TEMP B-TREE FOR ORDER BY'));
	const found: { table: string; access: Access; detail: string }[] = [];
	for (const detail of statement.plan) {
		const match = /^(SCAN|SEARCH) (\w+)(?: (.*))?$/.exec(detail);
		if (!match) continue;
		const table = names.get(match[2].toLowerCase()) ?? match[2].toLowerCase();
		if (!growing.has(table)) continue;
		const rest = match[3] ?? '';
		const access: Access =
			match[1] === 'SEARCH'
				? 'search'
				: rest.startsWith('VIRTUAL TABLE')
					? 'fts'
					: /USING (COVERING )?INDEX|USING INTEGER PRIMARY KEY/.test(rest) || (!rest && ordered)
						? 'walk'
						: 'scan';
		found.push({ table, access, detail });
	}
	return found;
}

/**
 * Whether a statement's plan is unindexed on a growing table: a SCAN with no index, or an index
 * walked with no LIMIT. FTS is judged by rows read, not plan (a MATCH is always a virtual scan).
 */
function unindexed(statement: Statement): string[] {
	const limited = /\bLIMIT\b/i.test(statement.sql);
	return accesses(statement)
		.filter(({ access }) => access === 'scan' || (access === 'walk' && !limited))
		.map(({ detail }) => detail);
}

function planVerdict(op: Measured): 'indexed' | 'walk' | 'fts' | 'SCAN' {
	const all = op.statements.flatMap((statement) => accesses(statement));
	if (op.statements.some((statement) => unindexed(statement).length > 0)) return 'SCAN';
	if (all.some(({ access }) => access === 'fts')) return 'fts';
	if (all.some(({ access }) => access === 'walk')) return 'walk';
	return 'indexed';
}

/** O(1) or O(log n): 100 times the history may cost at most twice the rows, plus a little. */
const bounded = (at1k: number, at100k: number) => at100k <= 2 * at1k + 25;

/**
 * Inbox pages whose filter finds little: they read up to a fixed cap at any size past it, so their
 * reads at 1k say nothing about 100k. A page reads at most `inboxRules.pageReadMax` index entries
 * (or newest items, for a channel), the item row of each to check the rest of the filter, and, when
 * it found less than a page, the window again for the next cursor (scan-budget.md, fixes 5 and 6).
 */
const pageCap = 3 * inboxRules.pageReadMax + 25;
const capped = new Set([
	'home (mixed inbox): inbox (channel with no items: voice)',
	'home (mixed inbox): inbox (channel with no items: voice, the next page)',
	'home (mixed inbox): inbox (author: the owner, channel email)',
	'home (mixed inbox): inbox search (rare word + one sender)',
	'home (mixed inbox): inbox search (rare word + channel chat)',
	'home (mixed inbox): inbox search (common word + channel with no items: voice)'
]);

// --- fixtures ------------------------------------------------------------------------------------

/**
 * Copies of the template that make the large size. The default suite runs 10 times the template
 * (about 10,000 history rows): an O(n) read is ten times its small size there, far past `bounded`.
 * `SCAN_GUARD=full` runs 100 times (about 100,000), the numbers in scan-budget.md, in about a minute.
 */
const fullRun = process.env.SCAN_GUARD === 'full';
const largeCopies = fullRun ? 99 : 9;
const largeLabel = fullRun ? '100k' : '10k';

const day = 86_400_000;
const historyStart = Date.UTC(2026, 0, 1);
const agentId = 'agent-1';
const agent = `agent:${agentId}`;
const owner = 'user:sam';
const zapierPlace = 'place:00000000-0000-4000-8000-000000009999';

const birth = (at: Date) => ({
	agentId,
	name: 'Scout',
	purpose: 'Find forums',
	owner: { organizationId: 'org-a', bornBy: owner, jurisdiction: null },
	actor: owner,
	bornAt: at,
	ownerAddress: {
		id: 'addr-owner',
		localPart: 'scout.0000000000000000',
		givenTo: owner,
		label: 'Owner',
		policy: { accept: 'anyone' as const },
		until: null,
		actor: owner,
		at
	}
});

const zapier = {
	id: 'hookzapier000001',
	givenTo: 'Zapier: allotment form',
	label: null,
	trust: 'instruction' as const,
	tools: ['post' as const],
	places: [zapierPlace],
	dailyTurns: 20,
	secret: newHookSecret(),
	actor: owner,
	at: new Date(historyStart - 3_600_000)
};
const contentHook = {
	...zapier,
	id: 'hookcontent00001',
	givenTo: 'GitHub: issues',
	trust: 'content' as const,
	tools: [],
	places: [],
	dailyTurns: null
};

const stub = (now: number) => ({
	directory: { project: async () => {} },
	turns: { begin: async () => null, act: async () => {} },
	now: () => new Date(now)
});

const plants = ['tomatoes', 'beans', 'leeks', 'garlic', 'squash', 'kale', 'peas', 'chard'];
/** Every body says `allotment`; one in 97 says `quince`; `comp…` prefixes compost and compare. */
function words(i: number): string {
	const rare = i % 97 === 0 ? ' Is the quince ready?' : '';
	return `The allotment compost needs turning before the ${plants[i % plants.length]} go in. Compare bed ${i % 31} with last year.${rare}`;
}

function strangerMail(i: number): ItemDraft {
	const sender = `grower${(i * 7) % 40}@example.com`;
	const thread = Math.floor(i / 3);
	return {
		channel: 'email',
		locale: `email:<thread-${thread}@example.com>`,
		author: `person:${sender}`,
		authorLabel: `Grower ${(i * 7) % 40}`,
		trust: 'content',
		subject: `Swap ${thread}`,
		body: words(i),
		contentHash: `sha256:mail-${i}`,
		externalId: `<m-${i}@example.com>`,
		attachments: [],
		meta: null,
		edges: [
			{ kind: 'sent-to', to: agent },
			...(i % 3 === 0 ? [] : [{ kind: 'reply-to', to: `email:<m-${i - 1}@example.com>` }])
		]
	};
}

function ownerMail(i: number): ItemDraft {
	return {
		channel: 'email',
		locale: `email:<owner-${i}@example.com>`,
		author: 'person:sam@example.com',
		authorLabel: 'Sam',
		trust: 'instruction',
		subject: `Plan ${i}`,
		body: `Please look at this. ${words(i)}`,
		contentHash: `sha256:owner-${i}`,
		externalId: `<o-${i}@example.com>`,
		attachments: [],
		meta: null,
		edges: []
	};
}

const ownerVia = { addressId: 'addr-owner', sender: 'sam@example.com', authenticated: true };
const listVia = (sender: string) => ({ addressId: 'addr-list', sender, authenticated: true });

async function signed(hook: { id: string; secret: string }, at: number, id: string, text: string) {
	const body = JSON.stringify({ subject: 'Form entry', text });
	const timestamp = Math.floor(at / 1000);
	const signature = await signV1(hook.secret, id, timestamp, body);
	return {
		hookId: hook.id,
		delivery: { scheme: 'v1' as const, id, timestamp, signatures: [signature], body },
		at: new Date(at)
	};
}

// --- AgentHome -------------------------------------------------------------------------------------

interface Home {
	readonly bench: Bench;
	readonly store: AgentStore;
}

async function newHome(): Promise<Home> {
	const storage = recording(homeMemory());
	const store = new AgentStore(storage);
	const bench = new Bench(storage);
	const born = new Date(historyStart - 2 * 3_600_000);
	await store.birth(birth(born));
	await store.issueAddress({
		id: 'addr-list',
		localPart: 'scout.1111111111111111',
		givenTo: 'list:gardening',
		label: 'Gardening list',
		policy: { accept: 'anyone' },
		until: null,
		actor: owner,
		at: born
	});
	await store.issueHook(zapier);
	await store.issueHook(contentHook);
	await bench.sync();
	return { bench, store };
}

/** The alarm hands a root on, the consumer reads its context, and the turn settles answered. */
async function answer(store: AgentStore, id: string, at: number) {
	await deliverOutbox(store, stub(at));
	store.turnContext(id);
	await store.settle(
		id,
		{ kind: 'answered', body: `Noted: ${words(at % 1000)}` },
		new Date(at + 2000)
	);
}

/** A forum turn: propose, grant when it waits, hand on, complete. */
async function forum(store: AgentStore, id: string, at: number, title: string, isPublic: boolean) {
	await deliverOutbox(store, stub(at));
	store.turnContext(id);
	const proposed = await store.propose(
		id,
		[{ tool: 'create_forum', title, ...(isPublic ? { visibility: 'public' as const } : {}) }],
		false,
		new Date(at + 2000)
	);
	if (!proposed || proposed.gate.decision === 'refused') return proposed;
	if (proposed.approval) {
		store.resolveApproval(proposed.approval.id, {
			decision: 'grant',
			actor: owner,
			at: new Date(at + 60_000)
		});
		await deliverOutbox(store, stub(at + 60_000));
	}
	const placeId = placeIdOf(proposed.action.destination as PlaceKey);
	await store.complete(
		proposed.action.id,
		{ ok: true, result: { kind: 'created', placeId, placeReceiptId: `pr-${at}` } },
		`Created the forum ${title}`,
		new Date(at + 61_000)
	);
	return proposed;
}

/**
 * A mixed inbox: owner chat with forum actions, mail from 40 senders in threads of three, owner
 * mail, and two hooks. One event every 4 minutes; each cycle of 20 events stores 30 items.
 */
async function mixedTemplate(home: Home, until: number): Promise<number> {
	const { store } = home;
	let mail = 0;
	let event = 0;
	let at = historyStart;
	const items = () => home.bench.count('item');
	while (items() < until) {
		const slot = event % 20;
		const cycle = Math.floor(event / 20);
		at = historyStart + event * 240_000;
		if ([0, 3, 6, 9, 12, 15].includes(slot) || (slot === 19 && cycle % 3 !== 0)) {
			const posted = await store.post({
				draft: { body: `What about bed ${event}? ${words(event)}`, clientId: `c-${event}` },
				author: owner,
				trust: 'instruction',
				at: new Date(at)
			});
			if (posted && posted !== 'conflict') await answer(store, posted.message.id, at);
		} else if (slot === 18 || slot === 19) {
			const posted = await store.post({
				draft: { body: `Create a forum called Swap ${event}`, clientId: `c-${event}` },
				author: owner,
				trust: 'instruction',
				at: new Date(at)
			});
			if (posted && posted !== 'conflict')
				await forum(store, posted.message.id, at, `Swap ${event}`, slot === 19);
		} else if (slot === 14) {
			const arrived = await store.arrive({
				draft: ownerMail(event),
				at: new Date(at),
				via: ownerVia
			});
			if (arrived && 'item' in arrived) await answer(store, arrived.item.id, at);
		} else if (slot === 16) {
			const received = await store.receiveHook(
				await signed(zapier, at, `msg_${event}`, `New plot request ${words(event)}`),
				new Date(at)
			);
			if (received.ok && received.arrived.item.status === 'delivered')
				await answer(store, received.arrived.item.id, at);
		} else if (slot === 17) {
			await store.receiveHook(
				await signed(contentHook, at, `gh_${event}`, `Issue opened: ${words(event)}`),
				new Date(at)
			);
		} else {
			const draft = strangerMail(mail++);
			await store.arrive({ draft, at: new Date(at), via: listVia(draft.author.slice(7)) });
		}
		event++;
		if (event % 50 === 0) await home.bench.sync();
	}
	await home.bench.sync();
	return at + 240_000 - historyStart;
}

/**
 * An agent on a mission: one stranger mail before its history, then a chat turn every 30 seconds
 * (an owner message and the agent's reply), about 5,800 items a day, and no mail since.
 */
async function missionTemplate(home: Home, until: number): Promise<number> {
	const { store } = home;
	const first = strangerMail(0);
	await store.arrive({
		draft: first,
		at: new Date(historyStart - 3_600_000),
		via: listVia('grower0@example.com')
	});
	let turn = 0;
	let at = historyStart;
	while (home.bench.count('item') < until) {
		at = historyStart + 30_000 * (turn + 1);
		const posted = await store.post({
			draft: { body: `Step ${turn}: ${words(turn)}`, clientId: `c-${turn}` },
			author: owner,
			trust: 'instruction',
			at: new Date(at)
		});
		if (posted && posted !== 'conflict') await answer(store, posted.message.id, at);
		turn++;
		if (turn % 50 === 0) await home.bench.sync();
	}
	await home.bench.sync();
	return at + 30_000 - historyStart;
}

/**
 * A mailbox: one owner chat turn before its history, then stranger mail every 4 minutes from 40
 * senders in threads of three, and no chat since. A turn's model context reads the chat before it.
 */
async function mailboxTemplate(home: Home, until: number): Promise<number> {
	const { store } = home;
	const before = historyStart - 3_600_000;
	const posted = await store.post({
		draft: { body: `Watch the list for me. ${words(1)}`, clientId: 'c-first' },
		author: owner,
		trust: 'instruction',
		at: new Date(before)
	});
	if (posted && posted !== 'conflict') await answer(store, posted.message.id, before);
	let mail = 0;
	let at = historyStart;
	while (home.bench.count('item') < until) {
		at = historyStart + mail * 240_000;
		const draft = strangerMail(mail++);
		await store.arrive({ draft, at: new Date(at), via: listVia(draft.author.slice(7)) });
		if (mail % 100 === 0) await home.bench.sync();
	}
	await home.bench.sync();
	return at + 240_000 - historyStart;
}

const copies = (n: number) =>
	`WITH RECURSIVE c(k) AS (SELECT 1 UNION ALL SELECT k + 1 FROM c WHERE k < ${n})`;
const sfx = (column: string) => `${column} || '~' || c.k`;
const sfxNullable = (column: string) =>
	`CASE WHEN ${column} IS NULL THEN NULL ELSE ${sfx(column)} END`;

/** The home's template, copied `n` times, each one span later. Every row is a real row's twin. */
function homeCopies(n: number, span: number): string[] {
	const history = `(SELECT id FROM receipt WHERE occurred_at >= ${historyStart})`;
	const seqSpan = `(SELECT MAX(seq) FROM item WHERE channel = 'chat')`;
	const threads = `(SELECT locale FROM item WHERE channel = 'email')`;
	return [
		`${copies(n)} INSERT INTO receipt (id, actor, verb, target, target_version, result,
			content_hash, occurred_at, cause_id, root_cause_id, depth, witness, signature, action_id)
		 SELECT ${sfx('r.id')}, r.actor, r.verb, ${sfx('r.target')}, r.target_version, r.result,
			r.content_hash, r.occurred_at + c.k * ${span},
			CASE WHEN r.cause_id IN ${history} THEN ${sfx('r.cause_id')} ELSE r.cause_id END,
			CASE WHEN r.root_cause_id IN ${history} THEN ${sfx('r.root_cause_id')} ELSE r.root_cause_id END,
			r.depth, r.witness, r.signature, ${sfxNullable('r.action_id')}
		 FROM c, receipt r WHERE r.occurred_at >= ${historyStart} ORDER BY c.k, r.rowid`,
		`${copies(n)}, s(span) AS ${seqSpan} INSERT INTO item (id, channel, locale, author, trust,
			subject, body, content_hash, external_id, attachments, meta, received_at, cause_id, seq,
			status, reason, receipt_id)
		 SELECT ${sfx('i.id')}, i.channel,
			CASE WHEN i.channel = 'email' THEN ${sfx('i.locale')} ELSE i.locale END,
			i.author, i.trust, i.subject, i.body, i.content_hash, ${sfxNullable('i.external_id')},
			i.attachments, i.meta, i.received_at + c.k * ${span}, ${sfxNullable('i.cause_id')},
			CASE WHEN i.seq IS NULL THEN NULL ELSE i.seq + c.k * s.span END, i.status, i.reason,
			${sfx('i.receipt_id')}
		 FROM c, s, item i WHERE i.received_at >= ${historyStart} ORDER BY c.k, i.n`,
		`${copies(n)} INSERT INTO edge (from_key, kind, to_key, item_id, created_at)
		 SELECT 'item:' || ${sfx('e.item_id')}, e.kind,
			CASE WHEN e.kind = 'reply-to' THEN ${sfx('e.to_key')} ELSE e.to_key END,
			${sfx('e.item_id')}, e.created_at + c.k * ${span}
		 FROM c, edge e WHERE e.created_at >= ${historyStart} ORDER BY c.k, e.created_at`,
		`${copies(n)} INSERT OR IGNORE INTO entity (key, label, first_seen, last_seen, items)
		 SELECT ${sfx('e.key')}, e.label, e.first_seen + c.k * ${span}, e.last_seen + c.k * ${span}, 1
		 FROM c, entity e WHERE e.key IN ${threads} AND e.first_seen >= ${historyStart}`,
		`${copies(n)} INSERT INTO action (id, message_id, cause_receipt_id, initiator, tool,
			destination, visibility, input, input_hash, tainted, status, reason, result, receipt_id,
			created_at, updated_at)
		 SELECT ${sfx('a.id')}, ${sfx('a.message_id')}, ${sfx('a.cause_receipt_id')}, a.initiator,
			a.tool, a.destination, a.visibility, a.input, a.input_hash, a.tainted, a.status, a.reason,
			a.result, ${sfxNullable('a.receipt_id')}, a.created_at + c.k * ${span},
			a.updated_at + c.k * ${span}
		 FROM c, action a ORDER BY c.k, a.created_at`,
		`${copies(n)} INSERT INTO approval (id, action_id, reason, status, requested_at, resolved_by,
			resolved_at, receipt_id)
		 SELECT ${sfx('p.id')}, ${sfx('p.action_id')}, p.reason, p.status,
			p.requested_at + c.k * ${span}, p.resolved_by, p.resolved_at + c.k * ${span},
			${sfxNullable('p.receipt_id')}
		 FROM c, approval p ORDER BY c.k, p.requested_at`
	];
}

const homeTables = ['item', 'receipt', 'edge', 'action', 'approval'] as const;

/** Rows per table that the template's history holds, for checking the copies' footprint. */
function footprint(bench: Bench): Record<string, number> {
	return Object.fromEntries(
		homeTables.map((table) => [
			table,
			bench.count(
				table,
				table === 'receipt'
					? `WHERE occurred_at >= ${historyStart}`
					: table === 'item'
						? `WHERE received_at >= ${historyStart}`
						: table === 'edge'
							? `WHERE created_at >= ${historyStart}`
							: ''
			)
		])
	);
}

async function seededHome(
	template: (home: Home, until: number) => Promise<number>,
	n: number
): Promise<Home & { end: number; template: Record<string, number> }> {
	const home = await newHome();
	const span = await template(home, 1000);
	const before = footprint(home.bench);
	if (n > 0) await home.bench.seed(...homeCopies(n, span));
	const after = footprint(home.bench);
	for (const table of homeTables) {
		if (after[table] !== before[table] * (n + 1)) {
			throw new Error(`copies of ${table}: ${after[table]}, expected ${before[table] * (n + 1)}`);
		}
	}
	return { ...home, end: historyStart + span * (n + 1), template: before };
}

/** Every AgentHome operation, on a cold object (a new store: watermarks unknown), at `now`. */
async function homeOps(seeded: Home & { end: number }, kind: 'mixed' | 'mission' | 'mailbox') {
	const { bench } = seeded;
	const now = seeded.end + 60_000;
	const t = (seconds: number) => new Date(now + seconds * 1000);
	const store = new AgentStore(bench.storage as unknown as AgentStorage);
	const op = <T>(name: string, work: () => T | Promise<T>) => bench.op(name, work);

	await op('wake (cold start)', () => {
		store.wake();
		store.pending(1);
		store.turnWaiting();
		store.arrivalWaiting(t(0));
	});
	const posted = await op('post (owner chat)', () =>
		store.post({
			draft: { body: `Next step? ${words(7)}`, clientId: 'ops-1' },
			author: owner,
			trust: 'instruction',
			at: t(0)
		})
	);
	if (!posted || posted === 'conflict') throw new Error('expected a post');
	const message = posted.message;
	await op('alarm (first after cold start)', () => deliverOutbox(store, stub(t(1).getTime())));
	await op('turnContext (chat)', () => store.turnContext(message.id));
	await op('settle (chat)', () =>
		store.settle(message.id, { kind: 'answered', body: 'On it.' }, t(3))
	);
	const second = await store.post({
		draft: { body: 'And then?', clientId: 'ops-2' },
		author: owner,
		trust: 'instruction',
		at: t(10)
	});
	if (!second || second === 'conflict') throw new Error('expected a post');
	await op('alarm (warm)', () => deliverOutbox(store, stub(t(11).getTime())));
	await bench.op('turnContext (chat, warm)', () => store.turnContext(second.message.id));
	await store.settle(second.message.id, { kind: 'answered', body: 'Then this.' }, t(12));
	await op('messages (catch up from a cursor)', () => store.messages(message.cursor, 50));
	await op('messages (first page)', () => store.messages(null, 50));

	// Live chat's reads (agents stage 8). Each is bounded by a LIMIT on an index walk or is a point
	// read, at every size and in every history: the mailbox proves a home full of mail is not walked.
	const paged = (page: ReturnType<AgentStore['latest']>) => {
		if (!page || page === 'invalid_cursor') throw new Error('expected a page of chat');
		return page;
	};
	await op('latest (first page)', () => paged(store.latest(null, 50)));
	// A page of two always has one above it: every history holds at least three chat messages.
	const top = paged(store.latest(null, 2));
	if (!top.older) throw new Error('expected an older page');
	await op('latest (an older page)', () => paged(store.latest(top.older, 50)));
	// A cursor a hundred messages back (as far as the mailbox's chat goes): the cursor's check,
	// then one page forward.
	const behind = paged(store.latest(null, 100)).items[0].cursor;
	await op('messages (strict, from a cursor)', () => {
		if (store.messages(behind, 50) === 'invalid_cursor') throw new Error('expected a page');
	});
	await op('opening', () => {
		if (!store.opening(t(13))) throw new Error('expected an opening');
	});
	await op('live catch-up (from a cursor)', () => {
		const caught = store.catchUp(message.cursor);
		if (!caught || caught === 'invalid_cursor') throw new Error('expected a catch-up');
		if (!caught.complete || caught.changes.length === 0) throw new Error('expected changes');
	});
	// Far behind: it reads one more than it may send, says so, and sends nothing.
	await op('live catch-up (far behind)', () => {
		const caught = store.catchUp(behind);
		if (!caught || caught === 'invalid_cursor') throw new Error('expected a catch-up');
		if (kind !== 'mailbox' && caught.complete) throw new Error('expected a reload');
	});
	await op('trail (first page)', () => store.trail(null, 50));
	const page = store.trail(null, 50);
	await op('trail (second page)', () => store.trail(page.next, 50));
	await op('inbox (newest)', () =>
		store.inbox({ q: null, channel: null, author: null, locale: null, before: null, limit: 20 })
	);
	await op('item (chat message: owner and chat locale)', () => store.item(message.id));

	if (kind === 'mission') return bench.ops;
	if (kind === 'mailbox') {
		const owned = await store.arrive({ draft: ownerMail(100_000), at: t(30), via: ownerVia });
		if (!owned || !('item' in owned)) throw new Error('expected owner mail');
		await op('alarm (warm, owner mail)', () => deliverOutbox(store, stub(t(31).getTime())));
		await op('turnContext (owner mail)', () => store.turnContext(owned.item.id));
		await op('inbox (channel: chat)', () =>
			store.inbox({ q: null, channel: 'chat', author: null, locale: null, before: null, limit: 20 })
		);
		return bench.ops;
	}

	const inbox = (query: Partial<Parameters<AgentStore['inbox']>[0]>) => () =>
		store.inbox({
			q: null,
			channel: null,
			author: null,
			locale: null,
			before: null,
			limit: 20,
			...query
		});
	const newest = inbox({})();
	await op('inbox (second page)', inbox({ before: newest.next }));
	await op('inbox (channel: email)', inbox({ channel: 'email' }));
	await op('inbox (channel: webhook)', inbox({ channel: 'webhook' }));
	await op('inbox (channel with no items: voice)', inbox({ channel: 'voice' }));
	await op('inbox (author: one sender)', inbox({ author: 'person:grower7@example.com' }));
	await op('inbox (locale: one thread)', inbox({ locale: 'email:<thread-3@example.com>' }));
	await op('inbox search (common word)', inbox({ q: 'allotment' }));
	await op('inbox search (rare word)', inbox({ q: 'quince' }));
	await op('inbox search (prefix)', inbox({ q: 'comp' }));
	await op('inbox search (common word, second page)', () => {
		const first = inbox({ q: 'allotment' })();
		return inbox({ q: 'allotment', before: first.next })();
	});
	await op(
		'inbox search (common word + one thread)',
		inbox({
			q: 'allotment',
			locale: 'email:<thread-3@example.com>'
		})
	);
	await op(
		'inbox search (common word + one sender)',
		inbox({
			q: 'allotment',
			author: 'person:grower7@example.com'
		})
	);
	await op(
		'inbox search (common word + channel webhook)',
		inbox({
			q: 'allotment',
			channel: 'webhook'
		})
	);
	// Filters that find little: each page reads at most `inboxRules.pageReadMax` rows (`capped`).
	const voice = inbox({ channel: 'voice' })();
	await op(
		'inbox (channel with no items: voice, the next page)',
		inbox({ before: voice.next, channel: 'voice' })
	);
	await op('inbox (author: the owner, channel email)', inbox({ author: owner, channel: 'email' }));
	await op(
		'inbox search (rare word + one sender)',
		inbox({ q: 'quince', author: 'person:grower7@example.com' })
	);
	await op('inbox search (rare word + channel chat)', inbox({ q: 'quince', channel: 'chat' }));
	await op(
		'inbox search (common word + channel with no items: voice)',
		inbox({ q: 'allotment', channel: 'voice' })
	);

	const mail = strangerMail(100_000);
	const arrived = await op('arrive (stranger mail)', () =>
		store.arrive({ draft: mail, at: t(20), via: listVia('grower0@example.com') })
	);
	if (!arrived || !('item' in arrived)) throw new Error('expected a stored mail');
	await op('arrive (redelivery)', () =>
		store.arrive({ draft: mail, at: t(21), via: listVia('grower0@example.com') })
	);
	await op('admit (known mail, second address)', () =>
		store.admit('addr-owner', {
			author: mail.author,
			externalId: mail.externalId!,
			sender: 'grower0@example.com',
			authenticated: true,
			at: t(22)
		})
	);
	await op('item (mail: sender, thread, agent)', () => store.item(arrived.item.id));

	const owned = await op('arrive (owner mail)', () =>
		store.arrive({ draft: ownerMail(100_000), at: t(30), via: ownerVia })
	);
	if (!owned || !('item' in owned)) throw new Error('expected owner mail');
	await op('alarm (warm, owner mail)', () => deliverOutbox(store, stub(t(31).getTime())));
	await op('turnContext (owner mail)', () => store.turnContext(owned.item.id));
	await op('settle (owner mail)', () =>
		store.settle(owned.item.id, { kind: 'answered', body: 'Done.' }, t(33))
	);

	const hooked = await op('receiveHook (instruction, daily cap)', async () =>
		store.receiveHook(await signed(zapier, t(40).getTime(), 'msg_ops', 'Post the welcome'), t(40))
	);
	if (!hooked.ok) throw new Error(`expected a delivery: ${hooked.reason}`);
	await deliverOutbox(store, stub(t(41).getTime()));
	await op('turnContext (webhook)', () => store.turnContext(hooked.arrived.item.id));
	await store.settle(hooked.arrived.item.id, { kind: 'answered', body: 'Posted.' }, t(42));

	const forumPost = await store.post({
		draft: { body: 'Create a forum called Seed Library', clientId: 'ops-forum' },
		author: owner,
		trust: 'instruction',
		at: t(50)
	});
	if (!forumPost || forumPost === 'conflict') throw new Error('expected a post');
	await deliverOutbox(store, stub(t(51).getTime()));
	store.turnContext(forumPost.message.id);
	const proposed = await op('propose (public forum: waits)', () =>
		store.propose(
			forumPost.message.id,
			[{ tool: 'create_forum', title: 'Seed Library', visibility: 'public' }],
			false,
			t(52)
		)
	);
	if (!proposed?.approval) throw new Error('expected an approval');
	await op('approvals (pending)', () => store.approvals('pending', null, 20));
	await op('approvals (all)', () => store.approvals(null, null, 20));
	await op('approvals (granted)', () => store.approvals('granted', null, 20));
	await op('resolveApproval (grant)', () =>
		store.resolveApproval(proposed.approval!.id, { decision: 'grant', actor: owner, at: t(60) })
	);
	await op('alarm (granted action)', () => deliverOutbox(store, stub(t(61).getTime())));
	await op('actionContext', () => store.actionContext(proposed.action.id));
	const placeId = placeIdOf(proposed.action.destination as PlaceKey);
	const outcome = {
		ok: true as const,
		result: { kind: 'created' as const, placeId, placeReceiptId: 'pr-ops' }
	};
	await op('complete (action)', () =>
		store.complete(proposed.action.id, outcome, 'Created Seed Library', t(70))
	);
	await op('complete (retry)', () =>
		store.complete(proposed.action.id, outcome, 'Created Seed Library', t(71))
	);

	const ready = await store.post({
		draft: { body: 'Create a forum called Bean Club', clientId: 'ops-ready' },
		author: owner,
		trust: 'instruction',
		at: t(80)
	});
	if (!ready || ready === 'conflict') throw new Error('expected a post');
	await deliverOutbox(store, stub(t(81).getTime()));
	await op('propose (forum: runs)', () =>
		store.propose(ready.message.id, [{ tool: 'create_forum', title: 'Bean Club' }], false, t(82))
	);

	await op('hooks (list)', () => store.hooks(null, 20, t(90)));
	await op('addresses (list)', () => store.addresses(null, 20));
	await op('profile', () => store.profile());
	await op('birthRecord', () => store.birthRecord());
	await op('birth (retry)', () => store.birth(birth(new Date(historyStart - 2 * 3_600_000))));
	await op('amend', () =>
		store.amend({ amendment: { purpose: 'Find forums and swaps' }, actor: owner, at: t(95) })
	);
	await op('alarm (listing)', () => deliverOutbox(store, stub(t(96).getTime())));

	return bench.ops;
}

// --- AgentHome: recall (R1) -----------------------------------------------------------------------

const recallCourses = ['COMP2041', 'COMP2521', 'COMP3311', 'COMP1511', 'COMP6080', 'COMP9020'];
const recallForums = [
	'place:00000000-0000-4000-8000-00000000f001',
	'place:00000000-0000-4000-8000-00000000f002',
	'place:00000000-0000-4000-8000-00000000f003'
];

/** What a perfect extractor answers for an owner's message about assessment `e`. */
function recallAnswer(e: number, at: number): ExtractionAnswer['items'][number]['claims'] {
	const code = recallCourses[e % recallCourses.length];
	const course = `course:${code.toLowerCase()}`;
	const iso = (ms: number) => new Date(ms).toISOString();
	const claims = [
		{ s: course, p: 'has-assessment', o: `assessment:${e}`, from: iso(at + 7 * day) },
		{ s: `assessment:${e}`, p: 'submitted', o: `submission:${e}`, from: iso(at) }
	];
	// The owner's enrolments: few, and never copied (the owner is an always-hub), as in life.
	if (e % 50 === 0) {
		claims.unshift({
			s: owner,
			p: 'enrolled-in',
			o: course,
			from: iso(at),
			to: iso(at + 90 * day)
		} as (typeof claims)[number]);
	}
	if (e % 10 === 0) {
		claims.push(
			{ s: `submission:${e}`, p: 'penalised', o: `penalty:${e}`, from: iso(at) },
			{ s: `challenge:${e}`, p: 'challenges', o: `penalty:${e}`, from: iso(at) }
		);
	}
	return claims.slice(0, 4).map((claim) => ({ ...claim, span: [0, 10] as const, conf: 90 }));
}

function recallNodes(e: number): ExtractionAnswer['items'][number]['nodes'] {
	const code = recallCourses[e % recallCourses.length];
	return [
		{ key: `course:${code.toLowerCase()}`, label: code, aliases: [code] },
		{ key: `assessment:${e}`, label: `Assignment ${e}` },
		{ key: `submission:${e}`, label: `Submission ${e}` },
		...(e % 10 === 0
			? [
					{ key: `penalty:${e}`, label: `Penalty ${e}` },
					{ key: `challenge:${e}`, label: `Challenge ${e}` }
				]
			: [])
	];
}

/** The alarm with the extraction Queue's producer, then the consumer's read, answer, and write. */
async function extractPending(store: AgentStore, now: number, events: Map<string, number>) {
	const pointers: ExtractPointer[] = [];
	await deliverOutbox(store, {
		...stub(now),
		interpreter: queueExtract({ send: async (pointer) => pointers.push(pointer) }),
		handOnDelayMs: 0
	});
	for (const pointer of pointers) {
		const batch = store.extractionBatch(pointer)!;
		const validated = validateExtraction(batch, {
			items: batch.items.flatMap((item) => {
				const e = events.get(item.id);
				if (e === undefined) return [];
				return [
					{ n: item.n, nodes: recallNodes(e), claims: recallAnswer(e, item.receivedAt.getTime()) }
				];
			})
		});
		if (!validated.ok) throw new Error('expected a readable answer');
		store.recordExtraction(validated.write);
	}
}

/**
 * A recall home: the owner tells the agent about an assessment every two hours (each message
 * extracted into 2 to 4 claims and 3 to 5 nodes) and the agent replies; every 50th message is an
 * enrolment of the owner's, and every 7th a word the tail finds.
 */
async function recallTemplate(home: Home, until: number): Promise<number> {
	const { store } = home;
	const events = new Map<string, number>();
	let e = 0;
	let at = historyStart;
	while (home.bench.count('item') < until) {
		at = historyStart + e * 2 * 3_600_000;
		const code = recallCourses[e % recallCourses.length];
		const enrol = e % 50 === 0;
		const posted = await store.post({
			draft: {
				body: enrol
					? `I'm enrolled in ${code} from today.`
					: `Assignment ${e} for ${code} is due in a week; I submitted it today.${e % 7 === 0 ? ' Quince.' : ''}`,
				clientId: `r-${e}`
			},
			author: owner,
			trust: 'instruction',
			at: new Date(at)
		});
		if (posted && posted !== 'conflict') {
			events.set(posted.message.id, e);
			await answer(store, posted.message.id, at);
		}
		await extractPending(store, at + 3000, events);
		// Recall R2: every fifth turn read a thread in one of three forums, about the course.
		if (posted && posted !== 'conflict' && e % 5 === 0) {
			store.recordRead({
				turn: posted.message.id,
				place: recallForums[e % recallForums.length],
				label: `forum ${e % recallForums.length}`,
				thread: `thread-${e}`,
				fromVersion: 1,
				version: 1 + (e % 7),
				hash: 'h',
				topics: [`course:${code.toLowerCase()}`],
				at: new Date(at + 1000)
			});
		}
		e++;
		if (e % 50 === 0) await home.bench.sync();
	}
	await home.bench.sync();
	return at + 2 * 3_600_000 - historyStart;
}

/**
 * Recall's tables copied `n` times beside the home's (`homeCopies`): every node recall gave an id,
 * suffixed and given an id `k` id-spans later (the owner and the agent are not copied); its aliases;
 * every claim not about an always-hub, on the copied nodes and items, `k` spans later; the
 * extraction records; then the day marks and watermarks the copies' items need.
 */
function recallCopies(n: number, span: number, items: number, nodes: number, claims: number) {
	const node = (column: string) =>
		`CASE WHEN ${column} IN (SELECT id FROM entity WHERE hub = 1 AND id IS NOT NULL) THEN ${column} ELSE ${column} + c.k * ${nodes} END`;
	return [
		`${copies(n)} INSERT INTO entity (key, label, first_seen, last_seen, items, id, hub)
		 SELECT ${sfx('e.key')}, e.label, e.first_seen + c.k * ${span}, e.last_seen + c.k * ${span}, 1,
			e.id + c.k * ${nodes}, 0
		 FROM c, entity e WHERE e.id IS NOT NULL AND e.hub = 0 ORDER BY c.k, e.id`,
		`${copies(n)} INSERT INTO alias (norm, entity, source, src)
		 SELECT ${sfx('a.norm')}, a.entity + c.k * ${nodes}, a.source, a.src + c.k * ${items}
		 FROM c, alias a ORDER BY c.k, a.norm`,
		`${copies(n)} INSERT INTO claim (s, p, valid_from, id, o, v, valid_to, superseded_by, src,
			span_start, span_end, trust, conf)
		 SELECT ${node('x.s')}, x.p, x.valid_from + c.k * ${span}, x.id + c.k * ${claims},
			CASE WHEN x.o IS NULL THEN NULL ELSE ${node('x.o')} END, x.v,
			x.valid_to + c.k * ${span}, x.superseded_by + c.k * ${claims}, x.src + c.k * ${items},
			x.span_start, x.span_end, x.trust, x.conf
		 FROM c, claim x WHERE x.s NOT IN (SELECT id FROM entity WHERE hub = 1 AND id IS NOT NULL)
		 ORDER BY c.k, x.id`,
		`${copies(n)} INSERT INTO extraction (n, version, claims, nodes)
		 SELECT x.n + c.k * ${items}, x.version, '[]', '[]' FROM c, extraction x ORDER BY c.k, x.n`,
		// Read pointers (recall R2): each copy's twin, `k` spans later in time (so in id), on the
		// copied forum, with its topics' mention rows.
		`${copies(n)} INSERT INTO read_ptr (id, place, address, version, from_version, hash, seen_at,
			turn, meta)
		 SELECT r.id + c.k * ${span} * 8, ${node('r.place')}, ${sfx('r.address')}, r.version,
			r.from_version, r.hash, r.seen_at + c.k * ${span}, ${sfxNullable('r.turn')}, r.meta
		 FROM c, read_ptr r ORDER BY c.k, r.id`,
		`${copies(n)} INSERT INTO mention (e, src)
		 SELECT ${node('m.e')}, m.src - c.k * ${span} * 8 FROM c, mention m ORDER BY c.k, m.e, m.src`,
		`INSERT INTO day_n (day, n) SELECT received_at / 86400000, MIN(n) FROM item WHERE true
		 GROUP BY received_at / 86400000 ON CONFLICT (day) DO NOTHING`,
		`UPDATE meta SET value = (SELECT MAX(n) FROM item) WHERE key = 'interpreted_through'`,
		// The watermark and the claim id counter share one row: `[through, claimId]`.
		`UPDATE meta SET value = json_array((SELECT MAX(n) FROM item), (SELECT MAX(id) FROM claim))
		 WHERE key = 'extracted_through'`
	];
}

async function recallOps(n: number): Promise<Measured[]> {
	const home = await newHome();
	const span = await recallTemplate(home, 1000);
	const { bench } = home;
	const count = (sql: string) =>
		Number((bench.storage.sql.exec(sql).toArray()[0] as { n: number }).n);
	const items = count(`SELECT MAX(n) AS n FROM item`);
	const nodes = count(`SELECT MAX(id) AS n FROM entity WHERE id IS NOT NULL`);
	const claimIds = count(`SELECT MAX(id) AS n FROM claim`);
	const template = count(`SELECT COUNT(*) AS n FROM claim`);
	if (n > 0) {
		await bench.seed(...homeCopies(n, span), ...recallCopies(n, span, items, nodes, claimIds));
		if (count(`SELECT COUNT(*) AS n FROM item`) !== items * (n + 1))
			throw new Error('copies of item: not one per template item');
		if (count(`SELECT COUNT(*) AS n FROM claim`) <= template * n)
			throw new Error('copies of claim: too few');
	}
	// The first half of history is the backlog (recall R2), already extracted: the alarm's history
	// pass counts a page of it and hands on its newest batch.
	await bench.seed(
		`UPDATE meta SET value = (SELECT MAX(n) FROM item) / 2 WHERE key = 'recall_since'`
	);
	const end = historyStart + span * (n + 1);
	const t = (seconds: number) => new Date(end + 60_000 + seconds * 1000);
	const store = new AgentStore(bench.storage as unknown as AgentStorage);
	const op = <T>(name: string, work: () => T | Promise<T>) => bench.op(name, work);
	store.wake();

	const events = new Map<string, number>();
	const posted = await store.post({
		draft: {
			body: 'Assignment 0 for COMP2041 is due in a week; I submitted it today.',
			clientId: 'ops-r'
		},
		author: owner,
		trust: 'instruction',
		at: t(0)
	});
	if (!posted || posted === 'conflict') throw new Error('expected a post');
	events.set(posted.message.id, 0);
	const pointers: ExtractPointer[] = [];
	await op('alarm (hands a batch on to extraction)', () =>
		deliverOutbox(store, {
			...stub(t(1).getTime()),
			interpreter: queueExtract({ send: async (pointer) => pointers.push(pointer) }),
			handOnDelayMs: 0
		})
	);
	const batch = await op('extractionBatch', () => store.extractionBatch(pointers[0])!);
	const validated = validateExtraction(batch, {
		items: batch.items.map((item) => ({
			n: item.n,
			nodes: recallNodes(0),
			claims: recallAnswer(0, item.receivedAt.getTime())
		}))
	});
	if (!validated.ok) throw new Error('expected a readable answer');
	await op('recordExtraction', () => store.recordExtraction(validated.write));
	await op('recordExtraction (redelivery)', () => store.recordExtraction(validated.write));
	await op('extractionBatch (redelivery)', () => store.extractionBatch(pointers[0]));
	await op('item (an extracted message)', () => store.item(posted.message.id));

	const week = {
		from: new Date(t(0).getTime() - 7 * day),
		to: new Date(t(0).getTime() + 14 * day)
	};
	const id = (key: string) => store.resolve(key).items[0].id;
	await op('resolve (a course code)', () => store.resolve('COMP2041'));
	await op('resolve (a node key)', () => store.resolve(owner));
	await op('claims (owner enrolled-in, a window)', () =>
		store.claims(id(owner), 'enrolled-in', week)
	);
	await op('claims (course has-assessment, a window)', () =>
		store.claims(id('course:comp2041'), 'has-assessment', week)
	);
	await op('claims (assessment submitted)', () => store.claims(id('assessment:0'), 'submitted'));
	await op('claims (owner enrolled-in, history)', () =>
		store.claims(id(owner), 'enrolled-in', null, false)
	);
	await op('claimsAbout (penalty challenges)', () =>
		store.claimsAbout(id('penalty:0'), 'challenges')
	);
	await store.post({
		draft: { body: 'Quince jam is ready', clientId: 'ops-tail' },
		author: owner,
		trust: 'instruction',
		at: t(10)
	});
	await op('tail (a word, past the watermark)', () => store.tail(['quince']));
	await op('dayBounds (a window)', () => store.dayBounds(week));

	// Recall R2: the tools' answers (each one RPC), read pointers, the settings, the backlog.
	const ask = (call: RecallCall) => () => store.recallAnswer(call);
	const claimsCall = (
		subject: string | null,
		predicate: string,
		window: { from: Date; to: Date } | null,
		object: string | null = null,
		history = false
	): RecallCall => ({ tool: 'claims', subject, object, predicate, window, history });
	await op('recall answer: resolve (a course code)', ask({ tool: 'resolve', name: 'COMP2041' }));
	await op(
		'recall answer: claims (owner enrolled-in, a window)',
		ask(claimsCall(owner, 'enrolled-in', week))
	);
	await op(
		'recall answer: claims (course has-assessment, a window)',
		ask(claimsCall('course:comp2041', 'has-assessment', week))
	);
	await op(
		'recall answer: claims (owner enrolled-in, history)',
		ask(claimsCall(owner, 'enrolled-in', null, null, true))
	);
	await op(
		'recall answer: claims (penalty challenges, by object)',
		ask(claimsCall(null, 'challenges', null, 'penalty:0'))
	);
	await op(
		'recall answer: tail (a word, past the watermark)',
		ask({ tool: 'tail', terms: ['quince'] })
	);
	await op(
		'recall answer: reads (three forums, topic first, a week)',
		ask({ tool: 'reads', places: recallForums, topics: ['course:comp2041'], window: week })
	);
	await op(
		'recall answer: reads (three forums, forum first, a week)',
		ask({ tool: 'reads', places: recallForums, topics: [], window: week })
	);
	const read = {
		turn: posted.message.id,
		place: recallForums[0],
		label: 'forum 0',
		thread: 'thread-now',
		fromVersion: 1,
		version: 3,
		hash: 'h',
		topics: ['course:comp2041'],
		at: t(20)
	};
	await op('recordRead (a thread read)', () => store.recordRead(read));
	await op('recordRead (the same read again)', () => store.recordRead(read));
	const settled = await op('settle (taint from a read pointer, the recall summary)', () =>
		store.settle(posted.message.id, { kind: 'answered', body: 'ok' }, t(21), {
			tainted: false,
			recall: { steps: 2, calls: [], reads: [] }
		})
	);
	await op('recall answer: cause (a reply)', ask({ tool: 'cause', item: settled!.reply!.id }));
	await op('item (a reply with a recall summary)', () => store.item(posted.message.id));
	await op('recallStatus', () => store.recallStatus(t(22)));
	await op('changeRecall (history on)', () => store.changeRecall({ history: true }, owner, t(23)));
	await op('alarm (counts the backlog, hands a history batch on)', () =>
		deliverOutbox(store, {
			...stub(t(24).getTime()),
			interpreter: queueExtract({ send: async () => {} }),
			handOnDelayMs: 0
		})
	);
	return bench.ops;
}

// --- ThinkingLedger and ThinkingRollup ------------------------------------------------------------

const haiku: ModelProfile = aModel('anthropic/claude-haiku-5.5', {
	name: 'Claude Haiku 5.5',
	pricing: { input: 100_000, output: 500_000, cachedInput: 10_000, cacheWrite: 100_000 }
});
const sonnet: ModelProfile = { ...haiku, id: 'anthropic/claude-sonnet-5.5', name: 'Sonnet' };
const scope: LedgerScope = { organizationId: 'org-a', agent: { id: agentId, name: 'Scout' } };

/** One model call through the real paths: reserve, then settle. Answers the usage id. */
function think(ledger: LedgerStore, i: number, at: number) {
	const version = ledger.settings(scope).version;
	const reservation = ledger.reserve({
		...scope,
		task: i % 3 === 0 ? 'plan' : 'reply',
		causeId: `message-${i}`,
		chain: [i % 2 === 0 ? haiku : sonnet],
		settingsVersion: version,
		rehearsal: true,
		cap: 1_000_000_000,
		inputTokens: 1_500,
		maxOutputTokens: 1_000,
		at: new Date(at)
	});
	if (!reservation.ok) throw new Error('expected a reservation');
	ledger.settle(scope, {
		reservationId: reservation.id,
		outcome: i % 50 === 0 ? 'failed' : 'answered',
		tokens: { inputTokens: 1_400, outputTokens: 120, cachedInputTokens: 0, cacheWriteTokens: 0 },
		costMicroUsd: 200,
		costSource: 'reported',
		latencyMs: 900,
		at: new Date(at + 1000)
	});
}

/**
 * A ledger with 1,000 usage rows over 30 days, or 100 times as many over the same 30 days: usage is
 * kept 35 days, so a ledger's history grows by how often its agent thinks, not by how long.
 */
async function ledgerOps(n: number): Promise<Measured[]> {
	const storage = recording(sqlMemory());
	const bench = new Bench(storage);
	const ledger = new LedgerStore(storage);
	ledger.migrate();
	const window = 30 * day;
	const start = historyStart;
	const step = window / 1000;
	const span = Math.floor(step / (n + 1));
	for (let i = 0; i < 1000; i++) {
		think(ledger, i, start + i * step);
		if (i % 100 === 0) await bench.sync();
	}
	await bench.sync();
	if (n > 0) {
		const usageColumns = `organization_id, agent, task, model, host, input_tokens, output_tokens,
			cached_input_tokens, cache_write_tokens, cost, cost_source, latency_ms, cause_id, outcome, refusal`;
		const totalColumns = `agent, model, task, calls, answered, failed, refused, input_tokens,
			output_tokens, cached_input_tokens, cost`;
		await bench.seed(
			`${copies(n)} INSERT INTO usage (id, at, day, ${usageColumns})
			 SELECT ${sfx('u.id')}, u.at + c.k * ${span},
				strftime('%Y-%m-%d', (u.at + c.k * ${span}) / 1000, 'unixepoch'), ${usageColumns
					.split(',')
					.map((column) => `u.${column.trim()}`)
					.join(', ')}
			 FROM c, usage u ORDER BY c.k, u.at`,
			// The running totals the real path keeps, for every day the copies reach.
			`INSERT INTO daily_total (day, ${totalColumns})
			 SELECT day, agent, model, task, COUNT(*), SUM(outcome = 'answered'),
				SUM(outcome = 'failed'), SUM(outcome = 'refused'), SUM(input_tokens),
				SUM(output_tokens), SUM(cached_input_tokens), SUM(cost)
			 FROM usage WHERE true GROUP BY day, agent, model, task
			 ON CONFLICT (day, agent, model, task) DO UPDATE SET calls = excluded.calls,
				answered = excluded.answered, failed = excluded.failed, refused = excluded.refused,
				input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens,
				cached_input_tokens = excluded.cached_input_tokens, cost = excluded.cost`,
			// And a year of older totals, as long as the ledger keeps them (400 days).
			`WITH RECURSIVE d(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM d WHERE n < 365)
			 INSERT INTO daily_total (day, ${totalColumns})
			 SELECT strftime('%Y-%m-%d', ${start / 1000} - d.n * 86400, 'unixepoch'), ${totalColumns}
			 FROM d, daily_total t WHERE t.day = '${new Date(start).toISOString().slice(0, 10)}'`
		);
	}
	const now = start + window + 60_000;
	await bench.op('wake', () => ledger.wake());
	await bench.op('settings', () => ledger.settings(scope));
	await bench.op('reserve and settle (with prune)', () => think(ledger, 1, now));
	await bench.op('totals (30 days)', () =>
		ledger.totals(
			scope,
			new Date(now - 29 * day).toISOString().slice(0, 10),
			new Date(now).toISOString().slice(0, 10)
		)
	);
	await bench.op('recent (50)', () => ledger.recent(scope, 50));
	await bench.op('alarm (reports, then reported)', () => {
		for (const report of ledger.reports(new Date(now + 2000)))
			ledger.reported(report.day, report.seq);
	});
	const current = ledger.settings(scope);
	await bench.op('saveSettings', () =>
		ledger.saveSettings(scope, {
			settings: { routes: current.routes, dailyBudgetMicroUsd: 5_000_000 },
			actor: owner,
			at: new Date(now + 3000)
		})
	);
	return bench.ops;
}

/** A rollup holding five agents' 200 days (1,000 rows), or 500 agents' (100,000 rows). */
async function rollupOps(n: number): Promise<Measured[]> {
	const storage = recording(sqlMemory());
	const bench = new Bench(storage);
	const rollup = new RollupStore(storage);
	rollup.migrate();
	const end = historyStart + 200 * day;
	const report = (a: number, d: number, seq: number) => ({
		organizationId: 'org-a',
		agent: { id: `agent-${a}`, name: `Agent ${a}` },
		day: new Date(end - d * day).toISOString().slice(0, 10),
		seq,
		dailyBudgetMicroUsd: 1_000_000,
		rows: [
			{
				day: new Date(end - d * day).toISOString().slice(0, 10),
				agent: `agent-${a}`,
				model: haiku.id,
				task: 'reply',
				calls: 10,
				answered: 10,
				failed: 0,
				refused: 0,
				inputTokens: 15_000,
				outputTokens: 1_200,
				cachedInputTokens: 0,
				costMicroUsd: 2_000
			}
		],
		at: new Date(end - d * day + 3_600_000)
	});
	let seq = 0;
	for (let d = 199; d >= 0; d--) {
		for (let a = 0; a < 5; a++) rollup.report(report(a, d, ++seq));
		if (d % 20 === 0) await bench.sync();
	}
	await bench.sync();
	if (n > 0) {
		await bench.seed(
			`${copies(n)} INSERT INTO agent (agent_id, name, daily_budget, seq, reported_at)
			 SELECT ${sfx('a.agent_id')}, a.name, a.daily_budget, a.seq, a.reported_at FROM c, agent a`,
			`${copies(n)} INSERT INTO agent_day (agent_id, day, seq)
			 SELECT ${sfx('a.agent_id')}, a.day, a.seq FROM c, agent_day a ORDER BY c.k, a.rowid`,
			`${copies(n)} INSERT INTO daily_total (day, agent_id, model, task, calls, answered, failed,
				refused, input_tokens, output_tokens, cached_input_tokens, cost)
			 SELECT t.day, ${sfx('t.agent_id')}, t.model, t.task, t.calls, t.answered, t.failed,
				t.refused, t.input_tokens, t.output_tokens, t.cached_input_tokens, t.cost
			 FROM c, daily_total t ORDER BY c.k, t.rowid`
		);
	}
	await bench.op('report (one agent-day)', () => rollup.report(report(1, -1, ++seq + 10_000)));
	await bench.op('read (30 days)', () =>
		rollup.read(
			new Date(end - 29 * day).toISOString().slice(0, 10),
			new Date(end).toISOString().slice(0, 10)
		)
	);
	return bench.ops;
}

// --- PlaceHome -------------------------------------------------------------------------------------

/** A forum of 40 threads and about 1,000 posts (thread 0 the busiest), or 100 times that. */
async function placeOps(n: number): Promise<Measured[]> {
	const storage = recording(sqlMemory());
	const bench = new Bench(storage);
	const place = new PlaceStore(storage as unknown as PlaceStorage);
	place.migrate();
	const scout: ActorKey = 'agent:scout';
	const alice: ActorKey = 'user:alice';
	await place.open({
		placeId: '00000000-0000-4000-8000-000000000001',
		slug: 'allotments',
		title: 'Allotments',
		description: 'Swaps and seeds',
		visibility: 'organisation',
		actor: alice,
		at: new Date(historyStart - 3_600_000)
	});
	const last = new Map<number, string>();
	let post = 0;
	const at = (i: number) => new Date(historyStart + i * 60_000);
	for (let thread = 0; thread < 40; thread++) {
		const postId = `p-${post}`;
		await place.startThread({
			threadId: `t-${thread}`,
			postId,
			title: `Swap ${thread}`,
			body: words(post),
			author: thread % 2 ? scout : alice,
			at: at(post),
			...(thread % 2 ? { action: { id: `act-${post}`, inputHash: `h-${post}` } } : {})
		});
		last.set(thread, postId);
		post++;
	}
	while (post < 1000) {
		const thread = post % 3 === 0 ? 0 : post % 40;
		const postId = `p-${post}`;
		await place.reply({
			postId,
			threadId: `t-${thread}`,
			replyTo: post % 2 ? (last.get(thread) ?? null) : null,
			body: words(post),
			author: post % 2 ? scout : alice,
			at: at(post),
			...(post % 2 ? { action: { id: `act-${post}`, inputHash: `h-${post}` } } : {})
		});
		last.set(thread, postId);
		post++;
		if (post % 100 === 0) await bench.sync();
	}
	await bench.sync();
	const span = 1000 * 60_000;
	if (n > 0) {
		const history = `(SELECT id FROM receipt WHERE occurred_at >= ${historyStart})`;
		await bench.seed(
			`${copies(n)} INSERT INTO thread (id, title, author, created_at, last_post_at, post_count,
				opening_post_id)
			 SELECT ${sfx('t.id')}, t.title, t.author, t.created_at + c.k * ${span},
				t.last_post_at + c.k * ${span}, t.post_count, ${sfx('t.opening_post_id')}
			 FROM c, thread t ORDER BY c.k, t.created_at`,
			`${copies(n)} INSERT INTO post (id, thread_id, reply_to, author, body, content_hash, created_at)
			 SELECT ${sfx('p.id')}, ${sfx('p.thread_id')}, ${sfxNullable('p.reply_to')}, p.author, p.body,
				p.content_hash, p.created_at + c.k * ${span}
			 FROM c, post p ORDER BY c.k, p.seq`,
			`${copies(n)} INSERT INTO receipt (id, actor, verb, target, target_version, result,
				content_hash, occurred_at, cause_id, root_cause_id, depth, witness, signature, action_id,
				input_hash)
			 SELECT ${sfx('r.id')}, r.actor, r.verb, ${sfx('r.target')}, r.target_version, r.result,
				r.content_hash, r.occurred_at + c.k * ${span},
				CASE WHEN r.cause_id IN ${history} THEN ${sfx('r.cause_id')} ELSE r.cause_id END,
				CASE WHEN r.root_cause_id IN ${history} THEN ${sfx('r.root_cause_id')} ELSE r.root_cause_id END,
				r.depth, r.witness, r.signature, ${sfxNullable('r.action_id')}, r.input_hash
			 FROM c, receipt r WHERE r.occurred_at >= ${historyStart} ORDER BY c.k, r.rowid`,
			`UPDATE place SET thread_count = (SELECT COUNT(*) FROM thread),
				post_count = (SELECT COUNT(*) FROM post),
				last_post_at = (SELECT MAX(last_post_at) FROM thread)`
		);
	}
	const now = historyStart + span * (n + 1) + 60_000;
	await bench.op('profile', () => place.profile());
	const first = await bench.op('threads (first page)', () => place.threads(null, 20));
	await bench.op('threads (second page)', () => place.threads(first.next, 20));
	await bench.op('thread (busiest, first page)', () => place.thread('t-0', null, 50));
	await bench.op('thread (busiest, a late page)', () => {
		const [{ seq }] = storage.sql
			.exec<{ seq: number }>(`SELECT MAX(seq) - 100 AS seq FROM post WHERE thread_id = 't-0'`)
			.toArray();
		const cursor = btoa(String(seq)).replaceAll('=', '');
		return place.thread('t-0', cursor, 50);
	});
	await bench.op('startThread (agent action)', () =>
		place.startThread({
			threadId: 't-ops',
			postId: 'p-ops-1',
			title: 'Seed swap',
			body: 'Who has spare seed?',
			author: scout,
			at: new Date(now),
			action: { id: 'act-ops-1', inputHash: 'h-ops-1' }
		})
	);
	const reply = {
		postId: 'p-ops-2',
		threadId: 't-0',
		replyTo: null,
		body: 'Me!',
		author: scout,
		at: new Date(now + 1000),
		action: { id: 'act-ops-2', inputHash: 'h-ops-2' }
	};
	await bench.op('reply (agent action)', () => place.reply(reply));
	await bench.op('reply (retry of a committed action)', () => place.reply(reply));
	await bench.op('open (retry)', () =>
		place.open({
			placeId: '00000000-0000-4000-8000-000000000001',
			slug: 'allotments',
			title: 'Allotments',
			description: 'Swaps and seeds',
			visibility: 'organisation',
			actor: alice,
			at: new Date(historyStart - 3_600_000)
		})
	);
	await bench.op('receipts (latest 50)', () => place.receipts(50));
	return bench.ops;
}

// --- known offenders -----------------------------------------------------------------------------

interface Offender {
	/** Rows read as measured at 1k, 10k and 100k history rows when this entry was written. */
	readonly rows: readonly [number, number, number];
	/** Part of the offence is a plan that scans a growing table. */
	readonly scans?: true;
	/** Why it stays, and the way out; scan-budget.md has it in full. */
	readonly why: string;
}

/**
 * Every operation that still reads more as history grows, with what it read (2026-12-12, after the
 * scan budget's fixes 1, 2, 4 to 10). Each stays by decision (Sam, 2026-12-12): offender 3 grows
 * with a day's traffic, not with history, and offender 11 with the organisation's agents. The guard
 * holds each to its numbers (it may not get worse) and fails once it is fixed, so this list stays
 * exact. See docs/architecture/scan-budget.md.
 */
const knownOffenders: Record<string, Offender> = {
	// Offender 3: a cold start reads back a day of items.
	'home (mission: chat every 30 s): wake (cold start)': {
		rows: [1057, 5806, 5806],
		why: 'recoverArrivalPosition reads back at most a day of items (turnRules.arrivalRecoveryMs), once per cold start: it grows with daily traffic, never with history, and a busy agent stays warm. Way out, if the meters show busy agents cold-starting: a partial index on turn roots (+1 row per turn-starting arrival, so re-open the row diet first)'
	},
	'home (mission: chat every 30 s): alarm (first after cold start)': {
		rows: [1084, 5923, 5923],
		why: 'as wake (cold start): the first arrival pass after a cold start reads forward from the recovered position over the same day of items; every later pass reads only what is new (fix 2)'
	},
	// Offender 11: the organisation's rollup grows with agents, not with one agent's history.
	'rollup: read (30 days)': {
		rows: [161, 1601, 16001],
		scans: true,
		why: 'reads every agent of the organisation: bounded by the five-agent cap today, and a known ceiling in scale.md, whose decided way out is the move to Analytics Engine'
	}
};

// --- the guard -----------------------------------------------------------------------------------

interface Row {
	readonly key: string;
	readonly small: Measured;
	readonly large: Measured;
}

const rows: Row[] = [];

beforeAll(async () => {
	miniflare = new Miniflare({
		compatibilityDate: '2026-07-10',
		modules: true,
		script: replayWorker,
		durableObjects: { REPLAY: { className: 'Replay', useSQLite: true } }
	});
	const worlds: [string, (n: number) => Promise<Measured[]>][] = [
		['home (mixed inbox)', async (n) => homeOps(await seededHome(mixedTemplate, n), 'mixed')],
		[
			'home (mission: chat every 30 s)',
			async (n) => homeOps(await seededHome(missionTemplate, n), 'mission')
		],
		[
			'home (mailbox: mail, no chat)',
			async (n) => homeOps(await seededHome(mailboxTemplate, n), 'mailbox')
		],
		['home (recall)', recallOps],
		['ledger', ledgerOps],
		['rollup', rollupOps],
		['place', placeOps]
	];
	for (const [world, run] of worlds) {
		const small = await run(0);
		const large = await run(largeCopies);
		for (const measured of small) {
			const twin = large.find((other) => other.op === measured.op);
			if (!twin) throw new Error(`${world}: ${measured.op} did not run at ${largeLabel}`);
			rows.push({ key: `${world}: ${measured.op}`, small: measured, large: twin });
		}
	}
	// SCAN_GUARD_REPORT=1 prints the measured table (run with --reporter=verbose to see it).
	const table = report();
	console.info(table);
	// Printed, not written to disk: app code holds no filesystem client (architecture:check).
	if (process.env.SCAN_GUARD_REPORT) console.log(table);
}, 600_000);

afterAll(async () => {
	await miniflare?.dispose();
});

function report(): string {
	const lines = [`\nScan guard: rows read per operation at 1k and ${largeLabel} history rows`];
	for (const row of rows) {
		const verdict = planVerdict(row.large);
		const growth = bounded(row.small.read, row.large.read) ? 'bounded' : 'GROWS';
		lines.push(
			`  ${row.key.padEnd(80)} ${String(row.small.read).padStart(7)} ${String(row.large.read).padStart(8)}  ${verdict.padEnd(7)} ${growth}`
		);
		if (growth === 'GROWS' || verdict === 'SCAN' || process.env.SCAN_GUARD_VERBOSE) {
			row.large.statements.forEach((statement, index) => {
				const small = row.small.statements[index];
				if (!process.env.SCAN_GUARD_VERBOSE && statement.read === 0 && !statement.plan.length)
					return;
				lines.push(
					`      ${String(small?.read ?? '?').padStart(6)} ${String(statement.read).padStart(7)}  ${process.env.SCAN_GUARD_VERBOSE ? statement.sql : statement.sql.slice(0, 140)}`
				);
				for (const detail of statement.plan) lines.push(`                      ${detail}`);
			});
		}
	}
	return lines.join('\n');
}

const sizeIndex = fullRun ? 2 : 1;

describe('scan guard', () => {
	it('measures every operation at both sizes', () => {
		expect(rows.length).toBeGreaterThan(80);
	});

	it('every table a plan touches is classified as growing or tiny', () => {
		const unclassified = new Set<string>();
		for (const row of rows) {
			for (const statement of row.large.statements) {
				const names = aliases(statement.sql);
				// Rows the statement makes itself: its common tables, and subqueries in FROM, which the
				// plan names as a co-routine or a materialised view.
				const named = commonTables(statement.sql);
				for (const detail of statement.plan) {
					const made = /^(?:CO-ROUTINE|MATERIALIZE) (\w+)/.exec(detail);
					if (made) named.add(made[1].toLowerCase());
				}
				for (const detail of statement.plan) {
					const match = /^(?:SCAN|SEARCH) (\w+)/.exec(detail);
					if (!match || detail.includes('(subquery') || match[1] === 'CONSTANT') continue;
					if (named.has(match[1].toLowerCase())) continue;
					const table = names.get(match[1].toLowerCase()) ?? match[1].toLowerCase();
					if (!growing.has(table) && !(table in tinyTables)) unclassified.add(table);
				}
			}
		}
		expect([...unclassified]).toEqual([]);
	});

	it('every statement on a growing table is indexed, or a known offender', () => {
		const found: string[] = [];
		for (const row of rows) {
			if (knownOffenders[row.key]?.scans) continue;
			for (const statement of [...row.small.statements, ...row.large.statements]) {
				for (const detail of unindexed(statement)) {
					found.push(`${row.key}: ${detail} in ${statement.sql.slice(0, 120)}`);
				}
			}
		}
		expect([...new Set(found)]).toEqual([]);
	});

	it('no operation reads more as history grows, or it is a known offender', () => {
		const grows = rows
			.filter((row) => !bounded(row.small.read, row.large.read))
			.filter((row) => !knownOffenders[row.key])
			.filter((row) => !(capped.has(row.key) && row.large.read <= pageCap))
			.map((row) => `${row.key}: ${row.small.read} -> ${row.large.read}`);
		expect(grows).toEqual([]);
	});

	it('a page whose filter finds little reads no more than its cap, at any size', () => {
		const over = rows
			.filter((row) => capped.has(row.key))
			.filter((row) => Math.max(row.small.read, row.large.read) > pageCap)
			.map((row) => `${row.key}: ${row.small.read}, ${row.large.read} (cap ${pageCap})`);
		expect(over).toEqual([]);
		expect(rows.filter((row) => capped.has(row.key))).toHaveLength(capped.size);
	});

	it('every known offender is still measured, no worse, and not yet fixed', () => {
		const problems: string[] = [];
		for (const [key, offender] of Object.entries(knownOffenders)) {
			const row = rows.find((candidate) => candidate.key === key);
			if (!row) {
				problems.push(`${key}: no longer measured`);
				continue;
			}
			const was = offender.rows[sizeIndex];
			if (row.large.read > Math.ceil(was * 1.1) + 25) {
				problems.push(`${key}: worse, ${row.large.read} rows at ${largeLabel} (was ${was})`);
			}
			const scans = [...row.small.statements, ...row.large.statements].some(
				(statement) => unindexed(statement).length > 0
			);
			if (bounded(row.small.read, row.large.read) && !scans) {
				problems.push(`${key}: fixed, remove it from knownOffenders`);
			}
		}
		expect(problems).toEqual([]);
	});
});
