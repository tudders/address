import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AgentStore, type AgentStorage } from '$lib/modules/agents/adapters/cloudflare/agent-store';
import {
	approvalFrame,
	broadcast,
	dropViewer,
	messageFrame,
	openLive,
	tokenFrame,
	watching
} from '$lib/modules/agents/adapters/cloudflare/live-sockets';
import {
	memorySockets,
	memoryStorage as homeMemory
} from '$lib/modules/agents/adapters/cloudflare/memory-storage.testing';
import { deliverOutbox } from '$lib/modules/agents/adapters/cloudflare/deliver-outbox';
import { queueExtract } from '$lib/modules/agents/adapters/cloudflare/queue-extract';
import type { ExtractPointer } from '$lib/modules/agents/ports/extract-homes';
import { createInMemoryThinking } from '$lib/modules/thinking/server';
import { consumeExtraction, type ExtractPorts } from './extract';
import type { RecallPoint } from './meters';
import {
	recallRules,
	validateExtraction,
	type ExtractionAnswer
} from '$lib/modules/agents/domain/recall';
import { sources as evaluationSources } from '../../../tests/fixtures/recall/evaluation-set';
import { goldAnswer } from '../../../tests/fixtures/recall/run';
import { newHookSecret, signV1 } from '$lib/modules/agents/adapters/cloudflare/hook-signature';
import { placeIdOf } from '$lib/modules/agents/domain/action';
import type { ItemDraft } from '$lib/modules/agents/domain/item';
import { liveRules } from '$lib/modules/agents/domain/live';
import type { MessageAnswering } from '$lib/modules/agents/domain/message';
import type { ResolvedProposal } from '$lib/modules/agents/domain/proposal';
import type { LedgerScope } from '$lib/modules/thinking/domain/agent';
import type { ModelProfile } from '$lib/modules/thinking/domain/model';
import { aModel } from '$lib/modules/thinking/domain/model.testing';
import { LedgerStore } from '$lib/modules/thinking/adapters/cloudflare/ledger-store';
import { memoryStorage as ledgerMemory } from '$lib/modules/thinking/adapters/cloudflare/memory-storage';
import { RollupStore } from '$lib/modules/thinking/adapters/cloudflare/rollup-store';
import { think as thinkLoop } from '$lib/modules/thinking/application/think';
import type { ThinkingDependencies } from '$lib/modules/thinking/application/dependencies';
import { createInMemoryCatalogue } from '$lib/modules/thinking/adapters/in-memory/model-catalogue';
import { createHeuristicScreen } from '$lib/modules/thinking/adapters/in-memory/prompt-screen';
import { rehearsalModels } from '$lib/modules/thinking/adapters/in-memory/rehearsal-models';
import type { ModelGateway } from '$lib/modules/thinking/ports/model-gateway';
import type { Post, Thread } from '$lib/modules/places/client';
import type { Proposed, TurnHomes, TurnMessage } from '$lib/modules/agents/server';
import { consumeTurn, mayApprove, type TurnPlaces, type TurnPorts } from './turns';
import type { InteractionPoint } from './meters';

// Rows written per turn, counted the way Durable Objects bill them (agents stage 9).
//
// Node's SQLite counts only the rows a statement changed; the platform also counts every index entry
// and FTS5 shadow-table row. So the stores run here on Node's SQLite with every statement recorded
// (with its bindings and transaction boundaries), and the recording is replayed, statement for
// statement, inside a SQLite-backed Durable Object in Miniflare (workerd, the same runtime as
// `wrangler dev`). Each replayed cursor's `rowsWritten` is what the platform reports.
//
// One replay request is one Durable Object event, as one RPC is in production. The numbers below are
// stage 9's as built (baseline in brackets: plain 33/10/6, forum 42/10/6, waiting 40, granted 29,
// mail 14/14). A change that moves rows changes them here first.
//
// Not counted, because they are not SQL: `setAlarm` (billed as one row written per call on
// SQLite-backed objects), Queue operations, and Durable Object requests.

type SqlValue = string | number | null;
type Entry =
	{ t: 'sql'; q: string; b: SqlValue[] } | { t: 'begin' } | { t: 'commit' } | { t: 'rollback' };

/** Durable Object storage over Node's SQLite that records every statement for replay. */
function recording(inner: AgentStorage): AgentStorage & { log: Entry[] } {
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

// Replays a recording inside one SQLite-backed Durable Object per name, nesting `transactionSync`
// as the recording did, and answers each statement's `rowsWritten`.
const replayWorker = `
export class Replay {
	constructor(state) { this.storage = state.storage; }
	async fetch(request) {
		const log = await request.json();
		const written = [];
		let i = 0;
		const run = () => {
			while (i < log.length) {
				const entry = log[i++];
				if (entry.t === 'begin') { this.storage.transactionSync(run); continue; }
				if (entry.t === 'commit') return;
				if (entry.t === 'rollback') throw new Error('a recorded transaction rolled back');
				const cursor = this.storage.sql.exec(entry.q, ...entry.b);
				cursor.toArray();
				written.push(cursor.rowsWritten);
			}
		};
		run();
		return Response.json({ written, size: this.storage.sql.databaseSize });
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

beforeAll(() => {
	miniflare = new Miniflare({
		compatibilityDate: '2026-07-10',
		modules: true,
		script: replayWorker,
		durableObjects: { REPLAY: { className: 'Replay', useSQLite: true } }
	});
});

afterAll(async () => {
	await miniflare.dispose();
});

/** One statement as the breakdown prints it: its first words, whitespace collapsed. */
function summary(query: string): string {
	return query.replace(/\s+/g, ' ').trim().slice(0, 90);
}

interface Counted {
	readonly phase: string;
	readonly total: number;
	/** How many SQL statements the phase ran, reads included. */
	readonly ran: number;
	readonly statements: {
		readonly rows: number;
		readonly sql: string;
		/** The statement's first binding: which `meta` key a meta write is (recall R1). */
		readonly first: SqlValue;
	}[];
}

/**
 * Runs the stores through named phases, each phase one Durable Object event per object touched, and
 * replays each phase's statements to count their rows.
 */
class Meter {
	private static made = 0;
	/** Each meter's objects get their own names, so one test's homes never meet another's. */
	private readonly prefix = `m${++Meter.made}-`;
	private readonly objects = new Map<string, ReturnType<typeof recording>>();
	/** Each object's `databaseSize` after its latest replayed phase. */
	readonly sizes = new Map<string, number>();
	readonly counted: Counted[] = [];
	/**
	 * Stage 8: what every `AgentHome` entry point ends with once it has sockets. When set, it runs
	 * after each home phase's work, inside that phase, so anything it wrote would be counted there.
	 */
	publish: (() => void) | null = null;
	/** SQL statements `publish` ran, over every phase. It must stay 0. */
	publishRan = 0;

	storage(name: string, inner: AgentStorage): AgentStorage {
		const storage = recording(inner);
		this.objects.set(name, storage);
		return storage;
	}

	/** Runs `work`, then replays what it wrote on `object` as one event. */
	async phase<T>(object: string, phase: string, work: () => T | Promise<T>): Promise<T> {
		const storage = this.objects.get(object)!;
		const from = storage.log.length;
		const result = await work();
		if (object === 'home' && this.publish) {
			const before = storage.log.length;
			this.publish();
			this.publishRan += storage.log.length - before;
		}
		const entries = storage.log.slice(from);
		const response = await miniflare.dispatchFetch(`http://replay/${this.prefix}${object}`, {
			method: 'POST',
			body: JSON.stringify(entries)
		});
		const { written, size } = (await response.json()) as { written: number[]; size: number };
		this.sizes.set(object, size);
		const sqls = entries.filter((entry) => entry.t === 'sql');
		const statements = sqls
			.map((entry, index) => ({
				rows: written[index],
				sql: summary(entry.q),
				first: entry.b[0] ?? null
			}))
			.filter((statement) => statement.rows > 0);
		this.counted.push({
			phase: `${object}:${phase}`,
			total: written.reduce((sum, rows) => sum + rows, 0),
			ran: sqls.length,
			statements
		});
		return result;
	}

	total(...phases: string[]): number {
		return this.counted
			.filter((counted) => phases.includes(counted.phase))
			.reduce((sum, counted) => sum + counted.total, 0);
	}

	/** SQL statements the named phases ran, reads included. */
	ran(...phases: string[]): number {
		return this.counted
			.filter((counted) => phases.includes(counted.phase))
			.reduce((sum, counted) => sum + counted.ran, 0);
	}

	print(title: string): void {
		const lines = [`\n${title}`];
		for (const counted of this.counted) {
			lines.push(`  ${counted.phase}: ${counted.total}`);
			for (const statement of counted.statements) {
				lines.push(`    ${String(statement.rows).padStart(3)}  ${statement.sql}`);
			}
		}
		console.info(lines.join('\n'));
	}
}

// --- fixtures ------------------------------------------------------------------------------------

const t0 = new Date('2026-12-12T10:00:00Z');
const at = (seconds: number) => new Date(t0.getTime() + seconds * 1000);

const birth = {
	agentId: 'agent-1',
	name: 'Scout',
	purpose: 'Find forums',
	owner: { organizationId: 'org-a', bornBy: 'user:sam', jurisdiction: null },
	actor: 'user:sam',
	bornAt: t0,
	ownerAddress: {
		id: 'addr-owner',
		localPart: 'scout.0000000000000000',
		givenTo: 'user:sam',
		label: 'Owner',
		policy: { accept: 'anyone' as const },
		until: null,
		actor: 'user:sam',
		at: t0
	}
};

const haiku: ModelProfile = aModel('anthropic/claude-haiku-5.5', {
	name: 'Claude Haiku 5.5',
	pricing: { input: 100_000, output: 500_000, cachedInput: 10_000, cacheWrite: 100_000 }
});

const scope: LedgerScope = { organizationId: 'org-a', agent: { id: 'agent-1', name: 'Scout' } };

let placeIds = 0;

/** A home and a ledger (and the organisation's rollup) for one agent, born, with nothing said yet. */
async function agent() {
	const meter = new Meter();
	const homeStorage = meter.storage('home', homeMemory());
	const home = new AgentStore(
		homeStorage,
		undefined,
		() => `00000000-0000-4000-8000-${String(++placeIds).padStart(12, '0')}`
	);
	const ledger = new LedgerStore(meter.storage('ledger', ledgerMemory()) as never);
	const rollup = new RollupStore(meter.storage('rollup', ledgerMemory()) as never);
	await meter.phase('home', 'birth', () => home.birth(birth));
	await meter.phase('ledger', 'migrate', () => ledger.migrate());
	await meter.phase('rollup', 'migrate', () => rollup.migrate());
	meter.counted.length = 0;
	return { meter, home, ledger, rollup, homeStorage };
}

type Agent = Awaited<ReturnType<typeof agent>>;

/** The owner says something: `post`, then the alarm hands the turn on (stage 6 steps 1–2). */
async function ownerSays({ meter, home }: Agent, body: string, second: number) {
	const posted = await meter.phase('home', 'post', () =>
		home.post({
			draft: { body, clientId: `client-${second}` },
			author: 'user:sam',
			trust: 'instruction',
			at: at(second)
		})
	);
	if (!posted || posted === 'conflict') throw new Error('expected a stored message');
	// The alarm's real pass: the outbox, then the turn watermark (send, then mark `thinking`).
	await meter.phase('home', 'deliver', () =>
		deliverOutbox(home, {
			directory: { project: async () => {} },
			turns: { begin: async () => null, act: async () => {} },
			now: () => at(second)
		})
	);
	await meter.phase('home', 'turnContext', () => home.turnContext(posted.message.id));
	return posted.message.id;
}

/**
 * One model call: reserve, then settle as answered (stage 6 step 4). A turn's is task `plan`; an
 * extraction batch's (recall R1) is task `extract`, counted under its own phase names.
 */
async function think({ meter, ledger }: Agent, second: number, task: 'plan' | 'extract' = 'plan') {
	const name = (phase: string) => (task === 'plan' ? phase : `extract-${phase}`);
	const version = await meter.phase(
		'ledger',
		name('settings'),
		() => ledger.settings(scope).version
	);
	const reservation = await meter.phase('ledger', name('reserve'), () =>
		ledger.reserve({
			...scope,
			task,
			causeId: task === 'plan' ? 'message' : 'extract:1-1',
			chain: [haiku],
			settingsVersion: version,
			rehearsal: true,
			cap: 1_000_000,
			inputTokens: 1_500,
			maxOutputTokens: task === 'plan' ? 1_000 : 4_096,
			at: at(second)
		})
	);
	if (!reservation.ok) throw new Error('expected a reservation');
	await meter.phase('ledger', name('settle'), () =>
		ledger.settle(scope, {
			reservationId: reservation.id,
			outcome: 'answered',
			tokens: { inputTokens: 1_400, outputTokens: 120, cachedInputTokens: 0, cacheWriteTokens: 0 },
			costMicroUsd: 200,
			costSource: 'reported',
			latencyMs: 900,
			at: at(second + 1)
		})
	);
}

/** The ledger's alarm a moment later: report the changed day to the rollup, then clear it. */
async function report({ meter, ledger, rollup }: Agent, second: number) {
	const reports = await meter.phase('ledger', 'alarm', () => {
		const built = ledger.reports(at(second));
		for (const sent of built) ledger.reported(sent.day, sent.seq);
		return built;
	});
	await meter.phase('rollup', 'report', () => {
		for (const sent of reports) rollup.report(sent);
	});
}

async function plainTurn(subject: Agent, body: string, second: number) {
	const messageId = await ownerSays(subject, body, second);
	await think(subject, second + 1);
	await subject.meter.phase('home', 'settle', () =>
		subject.home.settle(messageId, { kind: 'answered', body: 'Happy to help.' }, at(second + 3))
	);
	await report(subject, second + 5);
}

async function forumTurn(subject: Agent, title: string, second: number, visibility?: 'public') {
	const messageId = await ownerSays(subject, `Create a forum called ${title}`, second);
	await think(subject, second + 1);
	const proposal: ResolvedProposal = {
		tool: 'create_forum',
		title,
		...(visibility ? { visibility } : {})
	};
	const proposed = await subject.meter.phase('home', 'propose', () =>
		subject.home.propose(messageId, [proposal], false, at(second + 3))
	);
	if (!proposed) throw new Error('expected an action');
	await report(subject, second + 5);
	return proposed;
}

async function complete(subject: Agent, actionId: string, title: string, second: number) {
	const placeId = `00000000-0000-4000-8000-${String(placeIds).padStart(12, '0')}`;
	await subject.meter.phase('home', 'complete', () =>
		subject.home.complete(
			actionId,
			{ ok: true, result: { kind: 'created', placeId, placeReceiptId: 'place-receipt' } },
			`Created the forum ${title} (place:${placeId})`,
			at(second)
		)
	);
}

const homeTurn = ['home:post', 'home:deliver', 'home:turnContext'];
const ledgerTurn = ['ledger:settings', 'ledger:reserve', 'ledger:settle'];

function mail(second: number, body: string): ItemDraft {
	return {
		channel: 'email',
		locale: 'email:<thread@example.com>',
		author: 'person:friend@example.com',
		trust: 'content',
		subject: 'Allotments',
		body,
		contentHash: `sha256:mail-${second}`,
		externalId: `<m-${second}@example.com>`,
		attachments: [],
		meta: null,
		edges: [{ kind: 'sent-to', to: 'agent:agent-1' }]
	};
}

// --- the baseline --------------------------------------------------------------------------------

describe('rows written per turn (stage 9)', () => {
	it('counts a plain chat turn, the first and a later one the same day', async () => {
		const subject = await agent();
		await plainTurn(subject, 'Hello, what can you do?', 10);
		subject.meter.print('Plain turn, the first in the home and the ledger');
		const first = {
			home: subject.meter.total(...homeTurn, 'home:settle'),
			ledger: subject.meter.total(...ledgerTurn),
			hidden: subject.meter.total('ledger:alarm', 'rollup:report')
		};
		subject.meter.counted.length = 0;

		await plainTurn(subject, 'And what else?', 60);
		subject.meter.print('Plain turn, a later one the same day');
		const later = {
			home: subject.meter.total(...homeTurn, 'home:settle'),
			ledger: subject.meter.total(...ledgerTurn),
			hidden: subject.meter.total('ledger:alarm', 'rollup:report')
		};

		expect({ first, later }).toEqual({
			// The first turn also writes the owner's and the agent's entity rows on first sight.
			first: { home: 27, ledger: 9, hidden: 8 },
			later: { home: 24, ledger: 7, hidden: 4 }
		});
	});

	it('counts an owner chat turn that creates a forum', async () => {
		const subject = await agent();
		await plainTurn(subject, 'Hello', 10);
		subject.meter.counted.length = 0;

		const proposed = await forumTurn(subject, 'Allotment Swap', 60);
		await complete(subject, proposed.action.id, 'Allotment Swap', 70);
		subject.meter.print('Forum turn, after one earlier turn the same day');

		expect({
			home: subject.meter.total(...homeTurn, 'home:propose', 'home:complete'),
			ledger: subject.meter.total(...ledgerTurn),
			hidden: subject.meter.total('ledger:alarm', 'rollup:report')
		}).toEqual({ home: 33, ledger: 7, hidden: 4 });
	});

	it('counts a public forum that waits for an admin, and the granted action', async () => {
		const subject = await agent();
		await plainTurn(subject, 'Hello', 10);
		subject.meter.counted.length = 0;

		const proposed = await forumTurn(subject, 'Seed Library', 60, 'public');
		const waiting = subject.meter.total(...homeTurn, 'home:propose');
		subject.meter.print('Public forum: the turn that ends waiting');
		subject.meter.counted.length = 0;

		await subject.meter.phase('home', 'grant', () =>
			subject.home.resolveApproval(proposed.approval!.id, {
				decision: 'grant',
				actor: 'user:sam',
				at: at(100)
			})
		);
		await subject.meter.phase('home', 'deliver', () => {
			const [item] = subject.home.pending(1);
			subject.home.delivered(item.id);
		});
		await complete(subject, proposed.action.id, 'Seed Library', 110);
		subject.meter.print('Public forum: the grant and the action');

		// The waiting turn writes 1 row more since home migration 10: the approval's entry in
		// `approval_requested_idx`, so every approvals page is an index walk (scan-budget.md, fix 7).
		// With the ledger's 7 that is 39, under the trigger of 40 per action.
		expect({
			waiting,
			granted: subject.meter.total('home:grant', 'home:deliver', 'home:complete')
		}).toEqual({ waiting: 32, granted: 26 });
	});

	it('counts mail arriving: a short one and a 5 KB one', async () => {
		const subject = await agent();
		await plainTurn(subject, 'Hello', 10);
		subject.meter.counted.length = 0;

		await subject.meter.phase('home', 'arrive', () =>
			subject.home.arrive({ draft: mail(60, 'Any spare seed potatoes?'), at: at(60) })
		);
		const short = subject.meter.total('home:arrive');
		subject.meter.counted.length = 0;

		const words = 'allotment potatoes compost seedlings rhubarb trellis greenhouse watering ';
		await subject.meter.phase('home', 'arrive', () =>
			subject.home.arrive({ draft: mail(61, words.repeat(70)), at: at(61) })
		);
		subject.meter.print('A 5 KB mail');
		const long = subject.meter.total('home:arrive');
		subject.meter.counted.length = 0;

		await subject.meter.phase('home', 'arrive', () =>
			subject.home.arrive({ draft: mail(60, 'Any spare seed potatoes?'), at: at(62) })
		);

		// The short mail is the sender's first sight (its entity rows are written); the 5 KB one, from
		// the same sender in the same thread, writes none.
		expect({ short, long, redelivered: subject.meter.total('home:arrive') }).toEqual({
			short: 12,
			long: 10,
			redelivered: 0
		});
	});

	it('measures what a plain turn adds to the home and the ledger, in bytes', async () => {
		const subject = await agent();
		for (let turn = 0; turn < 10; turn++)
			await plainTurn(subject, `Warm-up message ${turn}`, turn * 60);
		const before = {
			home: subject.meter.sizes.get('home')!,
			ledger: subject.meter.sizes.get('ledger')!
		};
		const turns = 100;
		for (let turn = 10; turn < 10 + turns; turn++) {
			await plainTurn(subject, `What should I plant in bed ${turn} this spring?`, turn * 60);
		}
		const perTurn = (object: 'home' | 'ledger') =>
			Math.round((subject.meter.sizes.get(object)! - before[object]) / turns);
		console.info(
			`
Bytes per plain turn over ${turns} turns: home ${perTurn('home')}, ledger ${perTurn('ledger')}`
		);

		// Whole pages: SQLite grows by 4 KB at a time, so this is an average, not a per-row figure.
		expect(perTurn('home')).toBeGreaterThan(0);

		// Then turns that each create a forum (the action, its receipts, and the reply).
		const afterPlain = {
			home: subject.meter.sizes.get('home')!,
			ledger: subject.meter.sizes.get('ledger')!
		};
		const actions = 50;
		for (let turn = 0; turn < actions; turn++) {
			const second = (200 + turn) * 60;
			const proposed = await forumTurn(subject, `Allotment Swap ${turn}`, second);
			await complete(subject, proposed.action.id, `Allotment Swap ${turn}`, second + 10);
		}
		const perAction = (object: 'home' | 'ledger') =>
			Math.round((subject.meter.sizes.get(object)! - afterPlain[object]) / actions);
		console.info(
			`Bytes per forum action over ${actions} actions: home ${perAction('home')}, ledger ${perAction('ledger')}`
		);
		expect(perAction('home')).toBeGreaterThan(0);
	}, 20_000); // 160 turns replayed in Miniflare: about 5 s alone, more under a full parallel run
});

// --- stage 7: mail and webhooks instruct ---------------------------------------------------------
//
// The same turn as chat, started by owner mail or by a delivery to an `instruction` hook. Later turns
// with the sender already known, as stage 9's targets are (features/agents/stage7/docs/plan.md,
// "Rows per turn"). The trigger is 31 rows a plain turn and 40 an action, home and ledger.

const owner = { addressId: 'addr-owner', sender: 'sam@example.com', authenticated: true };

function ownerMail(second: number, overrides: Partial<ItemDraft> = {}): ItemDraft {
	return {
		channel: 'email',
		locale: `email:<t-${second}@example.com>`,
		author: 'person:sam@example.com',
		authorLabel: 'Sam',
		trust: 'instruction',
		subject: 'Create a forum',
		body: 'Create a forum called Allotment Swap',
		contentHash: `sha256:owner-${second}`,
		externalId: `<o-${second}@example.com>`,
		attachments: [],
		meta: null,
		edges: [],
		...overrides
	};
}

/** Owner mail arrives (`arrive`, via the owner address), then the alarm hands its turn on. */
async function ownerMails({ meter, home }: Agent, second: number, draft = ownerMail(second)) {
	const arrived = await meter.phase('home', 'arrive', () =>
		home.arrive({ draft, at: at(second), via: owner })
	);
	if (!arrived || !('item' in arrived)) throw new Error('expected a stored mail');
	await meter.phase('home', 'deliver', () =>
		deliverOutbox(home, {
			directory: { project: async () => {} },
			turns: { begin: async () => null, act: async () => {} },
			now: () => at(second)
		})
	);
	await meter.phase('home', 'turnContext', () => home.turnContext(arrived.item.id));
	return arrived.item.id;
}

const zapier = {
	id: 'hookzapier000001',
	givenTo: 'Zapier: allotment form',
	label: null,
	trust: 'instruction' as const,
	tools: ['post' as const],
	places: ['place:00000000-0000-4000-8000-000000009999'],
	dailyTurns: 20,
	secret: newHookSecret(),
	actor: 'user:sam',
	at: t0
};

/** A signed delivery to a hook (one home call), then the alarm hands its turn on. */
async function hookDelivers(
	{ meter, home }: Agent,
	second: number,
	hook: { id: string; secret: string },
	text: string,
	handOn = true
) {
	const body = JSON.stringify({ subject: 'Welcome', text });
	const timestamp = Math.floor(at(second).getTime() / 1000);
	const id = `msg_${second}`;
	const signature = await signV1(hook.secret, id, timestamp, body);
	const received = await meter.phase('home', 'arrive', () =>
		home.receiveHook(
			{
				hookId: hook.id,
				delivery: { scheme: 'v1', id, timestamp, signatures: [signature], body },
				at: at(second)
			},
			at(second)
		)
	);
	if (!received.ok) throw new Error(`expected a stored delivery: ${received.reason}`);
	if (!handOn) return received.arrived.item.id;
	await meter.phase('home', 'deliver', () =>
		deliverOutbox(home, {
			directory: { project: async () => {} },
			turns: { begin: async () => null, act: async () => {} },
			now: () => at(second)
		})
	);
	await meter.phase('home', 'turnContext', () => home.turnContext(received.arrived.item.id));
	return received.arrived.item.id;
}

const arrivalTurn = ['home:arrive', 'home:deliver', 'home:turnContext'];

describe('rows written per turn (stage 7)', () => {
	it('counts owner mail with a plain reply, and one that creates a forum', async () => {
		const subject = await agent();
		const first = await ownerMails(subject, 10);
		await think(subject, 11);
		await subject.meter.phase('home', 'settle', () =>
			subject.home.settle(first, { kind: 'answered', body: 'Hello.' }, at(13))
		);
		subject.meter.counted.length = 0;

		const plain = await ownerMails(subject, 60, ownerMail(60, { body: 'What can you do?' }));
		await think(subject, 61);
		await subject.meter.phase('home', 'settle', () =>
			subject.home.settle(plain, { kind: 'answered', body: 'Happy to help.' }, at(63))
		);
		subject.meter.print('Owner mail, plain reply, a later one');
		const plainRows = {
			arrive: subject.meter.total('home:arrive'),
			handOn: subject.meter.total('home:deliver', 'home:turnContext'),
			settle: subject.meter.total('home:settle'),
			home: subject.meter.total(...arrivalTurn, 'home:settle'),
			ledger: subject.meter.total(...ledgerTurn)
		};
		subject.meter.counted.length = 0;

		const forum = await ownerMails(subject, 120);
		await think(subject, 121);
		const proposed = await subject.meter.phase('home', 'propose', () =>
			subject.home.propose(
				forum,
				[{ tool: 'create_forum', title: 'Allotment Swap' }],
				false,
				at(123)
			)
		);
		await complete(subject, proposed!.action.id, 'Allotment Swap', 130);
		subject.meter.print('Owner mail that creates a forum');
		const forumRows = {
			home: subject.meter.total(...arrivalTurn, 'home:propose', 'home:complete'),
			ledger: subject.meter.total(...ledgerTurn)
		};

		expect({ plainRows, forumRows }).toEqual({
			plainRows: { arrive: 11, handOn: 1, settle: 12, home: 24, ledger: 7 },
			forumRows: { home: 33, ledger: 7 }
		});
		expect(plainRows.home + plainRows.ledger).toBeLessThanOrEqual(31);
		expect(forumRows.home + forumRows.ledger).toBeLessThanOrEqual(40);
	});

	it('counts owner mail copied to one other person: each recipient adds its edge', async () => {
		const subject = await agent();
		const first = await ownerMails(subject, 10);
		await subject.meter.phase('home', 'setup', () =>
			subject.home.settle(first, { kind: 'answered', body: 'Hello.' }, at(13))
		);
		subject.meter.counted.length = 0;

		const copied = await ownerMails(
			subject,
			60,
			ownerMail(60, { edges: [{ kind: 'sent-to', to: 'person:friend@example.com' }] })
		);
		await subject.meter.phase('home', 'settle', () =>
			subject.home.settle(copied, { kind: 'answered', body: 'Happy to help.' }, at(63))
		);
		// Reported, not held to the trigger: the plan accepts 2 rows a recipient, and 1 at first sight.
		expect(subject.meter.total(...arrivalTurn, 'home:settle')).toBe(27);
	});

	it('counts an instruction webhook with a plain reply, and one that posts', async () => {
		const subject = await agent();
		// Every write goes through a phase, so the replayed object holds what the store's does.
		const setup = <T>(work: () => T | Promise<T>) => subject.meter.phase('home', 'setup', work);
		await setup(() => subject.home.issueHook(zapier));
		// The first delivery posts to the place and waits for an admin, who grants it: the place is
		// then one the agent acted on, so a later tainted post there runs.
		const first = await hookDelivers(subject, 10, zapier, 'Post the welcome');
		await think(subject, 11);
		const waiting = await setup(() =>
			subject.home.propose(
				first,
				[{ tool: 'post', place: zapier.places[0], body: 'Welcome!' }],
				false,
				at(12)
			)
		);
		await setup(() => {
			subject.home.resolveApproval(waiting!.approval!.id, {
				decision: 'grant',
				actor: 'user:sam',
				at: at(13)
			});
			subject.home.delivered(subject.home.pending(1)[0].id);
		});
		const posted = (second: number) => ({
			ok: true as const,
			result: {
				kind: 'posted' as const,
				placeId: placeIdOf(zapier.places[0]),
				threadId: 'thread-1',
				postId: `post-${second}`,
				placeReceiptId: 'place-receipt'
			}
		});
		await setup(() => subject.home.complete(waiting!.action.id, posted(14), 'Posted.', at(14)));
		subject.meter.counted.length = 0;

		const plain = await hookDelivers(subject, 60, zapier, 'Say hello');
		await think(subject, 61);
		await subject.meter.phase('home', 'settle', () =>
			subject.home.settle(plain, { kind: 'answered', body: 'Hello.' }, at(63))
		);
		subject.meter.print('Instruction webhook, plain reply');
		const plainRows = {
			arrive: subject.meter.total('home:arrive'),
			home: subject.meter.total(...arrivalTurn, 'home:settle'),
			ledger: subject.meter.total(...ledgerTurn)
		};
		subject.meter.counted.length = 0;

		const post = await hookDelivers(subject, 120, zapier, 'Post again');
		await think(subject, 121);
		const proposed = await subject.meter.phase('home', 'propose', () =>
			subject.home.propose(
				post,
				[{ tool: 'post', place: zapier.places[0], body: 'Again!' }],
				false,
				at(123)
			)
		);
		expect(proposed?.action.status).toBe('ready');
		await subject.meter.phase('home', 'complete', () =>
			subject.home.complete(proposed!.action.id, posted(130), 'Posted.', at(130))
		);
		subject.meter.print('Instruction webhook that posts');
		const postRows = {
			home: subject.meter.total(...arrivalTurn, 'home:propose', 'home:complete'),
			ledger: subject.meter.total(...ledgerTurn)
		};

		expect({ plainRows, postRows }).toEqual({
			plainRows: { arrive: 8, home: 21, ledger: 7 },
			postRows: { home: 30, ledger: 7 }
		});
	});

	it('counts what starts no turn: a content webhook, a second path, a redelivery, a replay', async () => {
		const subject = await agent();
		const setup = <T>(work: () => T | Promise<T>) => subject.meter.phase('home', 'setup', work);
		const content = { ...zapier, id: 'hookcontent00001', trust: 'content' as const };
		await setup(() =>
			subject.home.issueHook({ ...content, tools: [], places: [], dailyTurns: null })
		);
		await hookDelivers(subject, 10, content, 'First', false);
		subject.meter.counted.length = 0;
		await hookDelivers(subject, 20, content, 'Create a forum called Spam', false);
		const contentHook = subject.meter.total('home:arrive');
		subject.meter.counted.length = 0;

		const mail = await ownerMails(subject, 30);
		await setup(() => subject.home.settle(mail, { kind: 'answered', body: 'Hello.' }, at(31)));
		await setup(() =>
			subject.home.issueAddress({
				...birth.ownerAddress,
				id: 'addr-list',
				localPart: 'scout.1111111111111111',
				givenTo: 'list:gardening'
			})
		);
		subject.meter.counted.length = 0;
		const seen = {
			author: 'person:sam@example.com',
			externalId: '<o-30@example.com>',
			sender: 'sam@example.com',
			authenticated: false,
			at: at(40)
		};
		await subject.meter.phase('home', 'admit', () => subject.home.admit('addr-list', seen));
		const secondPath = subject.meter.total('home:admit');
		subject.meter.counted.length = 0;

		await subject.meter.phase('home', 'admit', () => subject.home.admit('addr-list', seen));
		await subject.meter.phase('home', 'arrive', () =>
			subject.home.arrive({ draft: ownerMail(30), at: at(41), via: owner })
		);
		await hookDelivers(subject, 20, content, 'Create a forum called Spam', false);
		const again = subject.meter.total('home:admit', 'home:arrive');

		expect({ contentHook, secondPath, again }).toEqual({ contentHook: 8, secondPath: 3, again: 0 });
	});

	it('leaves the chat turns where stage 9 left them', async () => {
		const subject = await agent();
		await plainTurn(subject, 'Hello', 10);
		subject.meter.counted.length = 0;
		await plainTurn(subject, 'And what else?', 60);
		const plain = subject.meter.total(...homeTurn, 'home:settle');
		subject.meter.counted.length = 0;
		const proposed = await forumTurn(subject, 'Allotment Swap', 120);
		await complete(subject, proposed.action.id, 'Allotment Swap', 130);
		expect({
			plain,
			forum: subject.meter.total(...homeTurn, 'home:propose', 'home:complete')
		}).toEqual({ plain: 24, forum: 33 });
	});
});

// --- stage 8: live chat --------------------------------------------------------------------------
//
// The same turns with someone watching: a socket open on the home, every write published to it, and
// the reply relayed as `token` frames while the model writes. None of it may write a row
// (features/agents/stage8/docs/plan.md, "Rows and cost"). The home's own sockets are the runtime's
// (`ctx.getWebSockets`), so here a stand-in set takes their place and the store's statements are
// replayed as before: what is proved is that the upgrade's reads, `publish`, `stream`, `opening`,
// `latest`, and `dropViewer` add nothing to what a turn writes.

const liveNow = t0.getTime();

/**
 * Opens one viewer's socket on the home, as `AgentHome.fetch` does (the cursor check and the
 * catch-up read, then the socket), and from then on ends every home phase with `publish`.
 */
async function watch(subject: Agent, after: string | null = null) {
	const host = memorySockets();
	// Whatever earlier, unwatched writes staged: a home with no sockets empties it after every call.
	subject.home.takePublished();
	const opened = await subject.meter.phase('home', 'upgrade', () => {
		const opening = subject.home.catchUp(after);
		if (!opening || opening === 'invalid_cursor') throw new Error('expected an opening');
		return openLive(
			host,
			() => {
				const server = host.socket();
				return { client: server, server };
			},
			{
				organizationId: 'org-a',
				viewer: 'user:sam',
				until: liveNow + liveRules.leaseMs,
				after
			},
			opening,
			liveNow
		);
	});
	if (opened === 'too_many') throw new Error('expected a socket');
	subject.meter.publish = () => {
		const { messages, approvals } = subject.home.takePublished();
		broadcast(host, [...messages.map(messageFrame), ...approvals.map(approvalFrame)], liveNow);
	};
	return { host, socket: opened.client, caughtUp: opened.sent };
}

type Watch = Awaited<ReturnType<typeof watch>>;

/** The relay's calls for one reply: three `stream` RPCs, each one Durable Object event. */
async function relay(
	subject: Agent,
	live: Watch,
	causeId: string,
	answering: MessageAnswering | null
) {
	const words = ['Happy ', 'to ', 'help.'];
	for (const [seq, text] of words.entries()) {
		const reached = await subject.meter.phase('home', 'stream', () =>
			broadcast(live.host, [tokenFrame({ causeId, answering, attempt: 1, seq, text })], liveNow)
		);
		if (reached !== 1) throw new Error('expected the token to reach the socket');
	}
}

/** What the socket was sent, as `type` or `type:status`, so a test reads the order at a glance. */
function sent(live: Watch, from = 0): string[] {
	return live.socket.frames.slice(from).map((frame) => {
		if (frame.type === 'message') {
			const mine = frame.message.author === 'agent:agent-1' ? 'reply' : frame.message.status;
			return `message:${mine}`;
		}
		if (frame.type === 'approval') return `approval:${frame.approval.status}`;
		return frame.type;
	});
}

const tokens = ['token', 'token', 'token'];

describe('rows written per turn (stage 8: watched and streamed)', () => {
	it('a plain chat turn streamed to one socket writes what an unwatched one does', async () => {
		const subject = await agent();
		await plainTurn(subject, 'Hello', 10);
		subject.meter.counted.length = 0;
		const live = await watch(subject);
		expect(watching(live.host)).toBe(1);

		const id = await ownerSays(subject, 'And what else?', 60);
		await think(subject, 61);
		await relay(subject, live, id, null);
		await subject.meter.phase('home', 'settle', () =>
			subject.home.settle(id, { kind: 'answered', body: 'Happy to help.' }, at(63))
		);
		subject.meter.print('Plain turn, a later one, streamed to one socket');

		expect({
			home: subject.meter.total(...homeTurn, 'home:settle'),
			ledger: subject.meter.total(...ledgerTurn),
			live: subject.meter.total('home:upgrade', 'home:stream'),
			streamRan: subject.meter.ran('home:stream'),
			publishRan: subject.meter.publishRan
		}).toEqual({ home: 24, ledger: 7, live: 0, streamRan: 0, publishRan: 0 });
		// The socket saw the whole turn, in order: so the turn above really was published.
		expect(sent(live)).toEqual([
			'ready',
			'message:delivered',
			'message:thinking',
			...tokens,
			'message:answered',
			'message:reply'
		]);
	});

	it('a forum turn, and a public one that waits, streamed', async () => {
		const subject = await agent();
		await plainTurn(subject, 'Hello', 10);
		subject.meter.counted.length = 0;
		const live = await watch(subject);

		const forum = await ownerSays(subject, 'Create a forum called Allotment Swap', 60);
		await think(subject, 61);
		await relay(subject, live, forum, null);
		const proposed = await subject.meter.phase('home', 'propose', () =>
			subject.home.propose(
				forum,
				[{ tool: 'create_forum', title: 'Allotment Swap' }],
				false,
				at(63)
			)
		);
		await complete(subject, proposed!.action.id, 'Allotment Swap', 70);
		subject.meter.print('Forum turn, streamed');
		const forumRows = {
			home: subject.meter.total(...homeTurn, 'home:propose', 'home:complete'),
			ledger: subject.meter.total(...ledgerTurn)
		};
		subject.meter.counted.length = 0;
		const from = live.socket.frames.length;

		const waits = await ownerSays(subject, 'Create a public forum called Seed Library', 120);
		await think(subject, 121);
		await relay(subject, live, waits, null);
		const waiting = await subject.meter.phase('home', 'propose', () =>
			subject.home.propose(
				waits,
				[{ tool: 'create_forum', title: 'Seed Library', visibility: 'public' }],
				false,
				at(123)
			)
		);
		expect(waiting?.approval?.status).toBe('pending');
		const waitingRows = {
			home: subject.meter.total(...homeTurn, 'home:propose'),
			ledger: subject.meter.total(...ledgerTurn)
		};

		expect({ forumRows, waitingRows, publishRan: subject.meter.publishRan }).toEqual({
			forumRows: { home: 33, ledger: 7 },
			waitingRows: { home: 32, ledger: 7 },
			publishRan: 0
		});
		// The approval is pushed with the turn that asked for it.
		expect(sent(live, from)).toContain('approval:pending');
		expect(sent(live, from).filter((type) => type === 'token')).toHaveLength(3);
	});

	it('owner mail, plain and forum, streamed with its header', async () => {
		const subject = await agent();
		const first = await ownerMails(subject, 10);
		await subject.meter.phase('home', 'setup', () =>
			subject.home.settle(first, { kind: 'answered', body: 'Hello.' }, at(13))
		);
		await think(subject, 11);
		subject.meter.counted.length = 0;
		const live = await watch(subject);

		const plain = await ownerMails(
			subject,
			60,
			ownerMail(60, { subject: 'Seed Swap ideas', body: 'What can you do?' })
		);
		// What the consumer is told, and copies onto every chunk: 0 rows, from rows already read.
		const context = subject.home.turnContext(plain);
		expect(context?.answering).toEqual({ channel: 'email', label: 'Seed Swap ideas' });
		expect(context?.message.receivedAt).toEqual(at(60));
		await think(subject, 61);
		await relay(subject, live, plain, context!.answering);
		await subject.meter.phase('home', 'settle', () =>
			subject.home.settle(plain, { kind: 'answered', body: 'Happy to help.' }, at(63))
		);
		const plainRows = {
			home: subject.meter.total(...arrivalTurn, 'home:settle'),
			ledger: subject.meter.total(...ledgerTurn)
		};
		// The mail itself is not in the chat feed: tokens, then only the reply, both headed.
		expect(sent(live)).toEqual(['ready', ...tokens, 'message:reply']);
		expect(
			live.socket.frames.slice(1).map((frame) => 'answering' in frame && frame.answering)
		).toEqual([context!.answering, context!.answering, context!.answering, false]);
		const reply = live.socket.frames.at(-1);
		expect(reply?.type === 'message' && reply.message.answering).toEqual(context!.answering);
		subject.meter.counted.length = 0;

		const forum = await ownerMails(subject, 120);
		await think(subject, 121);
		await relay(subject, live, forum, { channel: 'email', label: 'Create a forum' });
		const proposed = await subject.meter.phase('home', 'propose', () =>
			subject.home.propose(
				forum,
				[{ tool: 'create_forum', title: 'Allotment Swap' }],
				false,
				at(123)
			)
		);
		await complete(subject, proposed!.action.id, 'Allotment Swap', 130);
		const forumRows = {
			home: subject.meter.total(...arrivalTurn, 'home:propose', 'home:complete'),
			ledger: subject.meter.total(...ledgerTurn)
		};

		expect({ plainRows, forumRows, publishRan: subject.meter.publishRan }).toEqual({
			plainRows: { home: 24, ledger: 7 },
			forumRows: { home: 33, ledger: 7 },
			publishRan: 0
		});
	});

	it('an instruction webhook streamed: plain, a post, and one refused out of scope', async () => {
		const subject = await agent();
		const setup = <T>(work: () => T | Promise<T>) => subject.meter.phase('home', 'setup', work);
		await setup(() => subject.home.issueHook(zapier));
		// As in stage 7's case: the first delivery's post is granted, so the place is one the agent
		// has acted on and a later tainted post there runs.
		const first = await hookDelivers(subject, 10, zapier, 'Post the welcome');
		await think(subject, 11);
		const granted = await setup(() =>
			subject.home.propose(
				first,
				[{ tool: 'post', place: zapier.places[0], body: 'Welcome!' }],
				false,
				at(12)
			)
		);
		await setup(() => {
			subject.home.resolveApproval(granted!.approval!.id, {
				decision: 'grant',
				actor: 'user:sam',
				at: at(13)
			});
			subject.home.delivered(subject.home.pending(1)[0].id);
		});
		const posted = (second: number) => ({
			ok: true as const,
			result: {
				kind: 'posted' as const,
				placeId: placeIdOf(zapier.places[0]),
				threadId: 'thread-1',
				postId: `post-${second}`,
				placeReceiptId: 'place-receipt'
			}
		});
		await setup(() => subject.home.complete(granted!.action.id, posted(14), 'Posted.', at(14)));
		subject.meter.counted.length = 0;
		const live = await watch(subject);
		const answering = { channel: 'webhook' as const, label: zapier.givenTo };

		const plain = await hookDelivers(subject, 60, zapier, 'Say hello');
		expect(subject.home.turnContext(plain)?.answering).toEqual(answering);
		await think(subject, 61);
		await relay(subject, live, plain, answering);
		await subject.meter.phase('home', 'settle', () =>
			subject.home.settle(plain, { kind: 'answered', body: 'Hello.' }, at(63))
		);
		const plainRows = {
			home: subject.meter.total(...arrivalTurn, 'home:settle'),
			ledger: subject.meter.total(...ledgerTurn)
		};
		subject.meter.counted.length = 0;

		const post = await hookDelivers(subject, 120, zapier, 'Post again');
		await think(subject, 121);
		await relay(subject, live, post, answering);
		const proposed = await subject.meter.phase('home', 'propose', () =>
			subject.home.propose(
				post,
				[{ tool: 'post', place: zapier.places[0], body: 'Again!' }],
				false,
				at(123)
			)
		);
		await subject.meter.phase('home', 'complete', () =>
			subject.home.complete(proposed!.action.id, posted(130), 'Posted.', at(130))
		);
		const postRows = {
			home: subject.meter.total(...arrivalTurn, 'home:propose', 'home:complete'),
			ledger: subject.meter.total(...ledgerTurn)
		};
		subject.meter.counted.length = 0;
		const from = live.socket.frames.length;

		// Outside what the hook may ask for: the gate refuses, and the reason is told in chat.
		const outside = await hookDelivers(subject, 180, zapier, 'Create a forum called Tool Library');
		await think(subject, 181);
		await relay(subject, live, outside, answering);
		const refused = await subject.meter.phase('home', 'propose', () =>
			subject.home.propose(
				outside,
				[{ tool: 'create_forum', title: 'Tool Library' }],
				false,
				at(183)
			)
		);
		expect(refused?.action.status).toBe('refused');
		subject.meter.print('Instruction webhook refused out of scope, streamed');
		const refusedRows = {
			home: subject.meter.total(...arrivalTurn, 'home:propose'),
			ledger: subject.meter.total(...ledgerTurn)
		};

		expect({ plainRows, postRows, refusedRows, publishRan: subject.meter.publishRan }).toEqual({
			plainRows: { home: 21, ledger: 7 },
			postRows: { home: 30, ledger: 7 },
			refusedRows: { home: 29, ledger: 7 },
			publishRan: 0
		});
		// The refusal's reply is stage 7's row, published at no cost; the delivery itself never is.
		expect(sent(live, from)).toEqual([...tokens, 'message:reply']);
	});

	it('the upgrade, the first read, the history, stream, and dropViewer write no row', async () => {
		const subject = await agent();
		await plainTurn(subject, 'Hello', 10);
		// The cursor a client held before two more turns: its upgrade catches up from there.
		const head = subject.home.latest(null, 50);
		if (!head || head === 'invalid_cursor') throw new Error('expected the latest page');
		await plainTurn(subject, 'And what else?', 60);
		await plainTurn(subject, 'And then?', 120);
		subject.meter.counted.length = 0;

		const live = await watch(subject, head.head);
		expect(live.caughtUp).toBe(4);
		await subject.meter.phase('home', 'opening', () => subject.home.opening(at(200)));
		const newest = await subject.meter.phase('home', 'latest', () => subject.home.latest(null, 2));
		if (!newest || newest === 'invalid_cursor') throw new Error('expected a page');
		await subject.meter.phase('home', 'latest', () => subject.home.latest(newest.older, 2));
		await subject.meter.phase('home', 'messages', () => subject.home.messages(head.head, 50));
		await relay(subject, live, 'no-such-root', null);
		const closed = await subject.meter.phase('home', 'dropViewer', () =>
			dropViewer(live.host, 'user:sam')
		);

		expect(closed).toBe(1);
		expect(live.socket.closed).toEqual({ code: 4403, reason: 'not_a_member' });
		const phases = ['upgrade', 'opening', 'latest', 'messages', 'stream', 'dropViewer'];
		expect(
			Object.fromEntries(phases.map((phase) => [phase, subject.meter.total(`home:${phase}`)]))
		).toEqual({ upgrade: 0, opening: 0, latest: 0, messages: 0, stream: 0, dropViewer: 0 });
		// The reads did run (and were replayed in workerd); `stream` and `dropViewer` ran no SQL.
		expect(subject.meter.ran('home:upgrade')).toBeGreaterThan(0);
		expect(subject.meter.ran('home:opening')).toBeGreaterThan(0);
		expect(subject.meter.ran('home:stream', 'home:dropViewer')).toBe(0);
		expect(subject.meter.publishRan).toBe(0);
	});
});

// --- recall R1: extraction beside the turn -------------------------------------------------------
//
// The same turns with the home's `Interpreter` plugged in as preview has it: the `EXTRACT` Queue's
// producer (`queueExtract`), whose messages are held here and run through the real consumer
// (`consumeExtraction`) with the rehearsal extractor answering. The alarm's hand-on is its own phase
// (`home:handOn`, a second `deliverOutbox` pass with the interpreter, which finds the turn already
// handed on), so the turn's own phases are exactly the ones counted above. Recall's rows are
// reported per unit (features/agents/recall/docs/plan.md, "R1, locked": "Rows") and never folded
// into the turn's 31 and 40. A socket watches throughout, so `publish` runs after every home phase,
// extraction's included.

/** The `EXTRACT` producer, as `AgentHome` builds it from the binding: the Queue is held here. */
function extractQueue() {
	const sent: ExtractPointer[] = [];
	const interpreter = queueExtract({
		send: async (pointer) => {
			sent.push(pointer);
		}
	});
	return { sent, interpreter };
}

type ExtractQueueHeld = ReturnType<typeof extractQueue>;

/**
 * The alarm hands new items to the Queue: its own phase, after the turn's `home:deliver`. With no
 * delay given it hands on at once (`EXTRACT_HANDON_MS=0`): an isolated message, handed on alone,
 * costs the same rows as one whose short batch waited out `recallRules.handOnDelayMs`.
 */
async function handOn(subject: Agent, queue: ExtractQueueHeld, second: number, delayMs = 0) {
	return subject.meter.phase('home', 'handOn', () =>
		deliverOutbox(subject.home, {
			directory: { project: async () => {} },
			turns: { begin: async () => null, act: async () => {} },
			interpreter: queue.interpreter,
			handOnDelayMs: delayMs,
			now: () => at(second)
		})
	);
}

/**
 * The consumer for every pointer the Queue holds: the home's one read, the model call (the rehearsal
 * extractor answers; the ledger's reservation and settle are counted on the measured ledger, under
 * `ledger:extract-*`), and the home's one write.
 */
async function extractHeld(subject: Agent, queue: ExtractQueueHeld, second: number) {
	const thinking = createInMemoryThinking({ rehearsal: true, now: () => at(second) });
	const points: RecallPoint[] = [];
	const ports: ExtractPorts = {
		homes: {
			extractionBatch: (pointer) =>
				subject.meter.phase('home', 'extractionBatch', () => subject.home.extractionBatch(pointer)),
			recordExtraction: (_agentId, write) =>
				subject.meter.phase('home', 'recordExtraction', () => subject.home.recordExtraction(write)),
			// Recall R2: a backlog batch the consumer could not extract (0 or 1 row).
			extractionRefused: (_agentId, pointer, reason) =>
				subject.meter.phase('home', 'extractionRefused', () =>
					subject.home.extractionRefused(pointer, reason, at(second))
				)
		},
		think: async (input) => {
			await think(subject, second, 'extract');
			return thinking.think(input);
		},
		meters: { recall: (point) => points.push(point) },
		now: () => at(second)
	};
	for (const pointer of queue.sent.splice(0)) {
		await consumeExtraction(ports, pointer, { attempt: 1, final: false });
	}
	return points;
}

const recallPhases = ['home:handOn', 'home:extractionBatch', 'home:recordExtraction'];

/** Recall's rows by unit, from the statements its phases wrote (plan, "R1, locked": "Rows"). */
function recallUnits(meter: Meter) {
	const units = {
		handOn: 0,
		record: 0,
		claims: 0,
		supersessions: 0,
		nodes: 0,
		idGiven: 0,
		dayMark: 0,
		/** `extracted_through`, which also holds the last claim id given (one row). */
		watermark: 0,
		other: 0
	};
	for (const counted of meter.counted) {
		if (!recallPhases.includes(counted.phase)) continue;
		for (const { rows, sql, first } of counted.statements) {
			if (sql.startsWith('INSERT INTO meta')) {
				if (first === 'interpreted_through') units.handOn += rows;
				else if (first === 'extracted_through') units.watermark += rows;
				else units.other += rows;
			} else if (sql.startsWith('INSERT INTO extraction')) units.record += rows;
			else if (sql.startsWith('INSERT INTO claim')) units.claims += rows;
			else if (sql.startsWith('UPDATE claim')) units.supersessions += rows;
			else if (sql.startsWith('UPDATE entity SET id')) units.idGiven += rows;
			else if (/^(INSERT INTO entity|UPDATE entity|INSERT OR IGNORE INTO alias)/.test(sql)) {
				units.nodes += rows;
			} else if (sql.startsWith('INSERT INTO day_n')) units.dayMark += rows;
			else units.other += rows;
		}
	}
	const total = Object.values(units).reduce((sum, rows) => sum + rows, 0);
	return { ...units, total };
}

const enrolment = "I'm enrolled in COMP2041 Software Construction from 3 June 2026";

describe('rows written per turn (recall R1: extraction beside the turn)', () => {
	it('a plain chat turn whose message is extracted: the turn writes 31, recall its own', async () => {
		const subject = await agent();
		const queue = extractQueue();
		// A first turn, extracted, so the day's mark and the owner's first sight are behind us.
		await plainTurn(subject, 'Hello', 10);
		await handOn(subject, queue, 15);
		await extractHeld(subject, queue, 16);
		subject.meter.counted.length = 0;
		const live = await watch(subject);

		const id = await ownerSays(subject, enrolment, 60);
		await handOn(subject, queue, 60);
		expect(queue.sent).toEqual([
			{ agentId: 'agent-1', from: expect.any(Number), to: expect.any(Number), version: 1 }
		]);
		await think(subject, 61);
		// The extraction runs while the turn is under way: the consumer is another Worker.
		const points = await extractHeld(subject, queue, 62);
		await relay(subject, live, id, null);
		await subject.meter.phase('home', 'settle', () =>
			subject.home.settle(id, { kind: 'answered', body: 'Happy to help.' }, at(63))
		);
		const view = await subject.meter.phase('home', 'item', () => subject.home.item(id));
		subject.meter.print('Recall R1: a plain chat turn whose message is extracted');

		// The turn: exactly stage 8's, frames included.
		expect({
			home: subject.meter.total(...homeTurn, 'home:settle'),
			ledger: subject.meter.total(...ledgerTurn),
			publishRan: subject.meter.publishRan
		}).toEqual({ home: 24, ledger: 7, publishRan: 0 });
		expect(sent(live)).toEqual([
			'ready',
			'message:delivered',
			'message:thinking',
			...tokens,
			'message:answered',
			'message:reply'
		]);

		// Recall's own rows, by unit: an isolated fact-bearing message, handed on alone (in production
		// once its short batch has waited `handOnDelayMs`). The enrolment is one claim on a node (2), a
		// new node with its id (2) and three aliases (3), its record, and the two marks (the hand-on
		// mark, and the watermark row that also holds the claim counter); the day's mark was the first
		// turn's. The owner, the claim's subject, is a node the structural graph saw first, so it is
		// given its id now (2): once per home, at its first claim about the owner.
		const units = recallUnits(subject.meter);
		console.info('Recall rows, plain turn (one extracted message):', JSON.stringify(units));
		expect(subject.meter.total('home:extractionBatch')).toBe(0);
		expect(units).toEqual({
			handOn: 1,
			record: 1,
			claims: 2,
			supersessions: 0,
			nodes: 5,
			idGiven: 2,
			dayMark: 0,
			watermark: 1,
			other: 0,
			total: 12
		});
		expect(units.total).toBe(subject.meter.total(...recallPhases));
		// The model call's ledger rows, per batch: not the home's, and not the turn's.
		expect(
			subject.meter.total(
				'ledger:extract-settings',
				'ledger:extract-reserve',
				'ledger:extract-settle'
			)
		).toBe(7);
		expect(points).toMatchObject([{ kind: 'extract', outcome: 'extracted', claims: 1, nodes: 1 }]);

		// The item view's extraction: reads only.
		expect(view?.extraction).toMatchObject({
			state: 'extracted',
			claims: [
				{
					predicate: 'enrolled-in',
					object: { key: 'course:comp2041' },
					span: { text: 'enrolled in COMP2041 Software Construction from 3 June 2026' }
				}
			]
		});
		expect(subject.meter.total('home:item')).toBe(0);
		expect(subject.meter.ran('home:item')).toBeGreaterThan(0);
	});

	it("an action turn with its action's item extracted: the turn writes 40, recall its own", async () => {
		const subject = await agent();
		const queue = extractQueue();
		await plainTurn(subject, 'Hello', 10);
		await handOn(subject, queue, 15);
		await extractHeld(subject, queue, 16);
		subject.meter.counted.length = 0;
		const live = await watch(subject);

		const title = 'COMP2041 Study Group';
		const forum = await ownerSays(subject, `Create a forum called ${title}`, 60);
		await handOn(subject, queue, 60);
		await think(subject, 61);
		const points = await extractHeld(subject, queue, 62);
		await relay(subject, live, forum, null);
		const proposed = await subject.meter.phase('home', 'propose', () =>
			subject.home.propose(forum, [{ tool: 'create_forum', title }], false, at(63))
		);
		await complete(subject, proposed!.action.id, title, 70);
		// `complete` arms the alarm: it hands the action's item on.
		await handOn(subject, queue, 70);
		expect(queue.sent).toHaveLength(1);
		points.push(...(await extractHeld(subject, queue, 71)));
		const replies = subject.home.messages(null, 50);
		if (!replies) throw new Error('expected messages');
		const actionItem = replies.items.at(-1)!;
		expect(actionItem.body).toContain(`Created the forum ${title}`);
		const view = await subject.meter.phase('home', 'item', () => subject.home.item(actionItem.id));
		subject.meter.print("Recall R1: an action turn, its message and its action's item extracted");

		expect({
			home: subject.meter.total(...homeTurn, 'home:propose', 'home:complete'),
			ledger: subject.meter.total(...ledgerTurn),
			publishRan: subject.meter.publishRan
		}).toEqual({ home: 33, ledger: 7, publishRan: 0 });
		expect(sent(live)).toEqual([
			'ready',
			'message:delivered',
			'message:thinking',
			...tokens,
			'message:answered',
			'message:reply'
		]);

		// Two batches: the message (it names COMP2041: a new node with three aliases, no claim; the
		// rehearsal takes "Study Group" for the course's name) and the action's item (it names the
		// same course: a record, no new node). Each batch moves both marks.
		const units = recallUnits(subject.meter);
		console.info('Recall rows, action turn (message and action item):', JSON.stringify(units));
		expect(subject.meter.total('home:extractionBatch')).toBe(0);
		expect(units).toEqual({
			handOn: 2,
			record: 2,
			claims: 0,
			supersessions: 0,
			nodes: 5,
			idGiven: 0,
			dayMark: 0,
			watermark: 2,
			other: 0,
			total: 11
		});
		expect(points.map((point) => point.outcome)).toEqual(['extracted', 'extracted']);
		expect(view?.extraction).toMatchObject({
			state: 'extracted',
			claims: [],
			nodes: [{ key: 'course:comp2041' }]
		});
		expect(subject.meter.total('home:item')).toBe(0);
		expect(subject.meter.ran('home:item')).toBeGreaterThan(0);
	});
	it('hands a conversation on twenty items at a time: one batch, two fixed rows', async () => {
		// Ten turns (ten owner messages, ten replies) inside the hand-on delay: the alarm after each
		// turn hands nothing on; the twentieth item fills the batch, and one batch goes.
		const subject = await agent();
		const queue = extractQueue();
		await plainTurn(subject, 'Hello', 10);
		await handOn(subject, queue, 15);
		await extractHeld(subject, queue, 16);
		subject.meter.counted.length = 0;
		const due: (number | null)[] = [];
		for (let turn = 0; turn < 10; turn++) {
			const second = 60 + turn * 20;
			const said =
				turn % 3 === 0
					? `I'm enrolled in COMP${2041 + turn} Topic ${turn} from 3 June 2026`
					: `COMP2041 lab ${turn} went fine`;
			await plainTurn(subject, said, second);
			due.push(await handOn(subject, queue, second + 6, recallRules.handOnDelayMs));
		}
		expect(due.slice(0, 9).every((at) => at !== null && at > 0)).toBe(true);
		expect(due[9]).toBeNull();
		expect(queue.sent).toHaveLength(1);
		expect(queue.sent[0].to - queue.sent[0].from + 1).toBe(20);
		await extractHeld(subject, queue, 400);

		const units = recallUnits(subject.meter);
		console.info('Recall rows, a 20-item conversation batch (10 messages):', JSON.stringify(units));
		// The batch's fixed rows: its hand-on mark and its watermark row, once for twenty items.
		expect({ handOn: units.handOn, watermark: units.watermark, other: units.other }).toEqual({
			handOn: 1,
			watermark: 1,
			other: 0
		});
		// The nine passes that found a short batch wrote nothing; the tenth wrote the one mark.
		expect(subject.meter.total('home:handOn')).toBe(1);
		// Four enrolments name four new courses (a node, its id, three aliases each), and the lab
		// messages name COMP2041, already known: 42 rows for ten messages, 4.2 each.
		expect(units.total).toBe(42);
	});

	it('reports the rows per extracted item at the spike mix, and at the evaluation set', async () => {
		/**
		 * Owner messages posted in order, the alarm handing on `batchSize` at a time, each batch read,
		 * answered, validated, and written back. Recall's rows, per message.
		 */
		const measure = async (
			messages: readonly { body: string; second: number }[],
			batchSize: number,
			// Checked by `validateExtraction`, as a model's answer is: any object shaped like an item.
			answerOf: (index: number) => object | null
		) => {
			const subject = await agent();
			const queue = extractQueue();
			const setup = <T>(work: () => T | Promise<T>) => subject.meter.phase('home', 'setup', work);
			const byId = new Map<string, number>();
			let pending = 0;
			for (const [index, message] of messages.entries()) {
				const posted = await setup(() =>
					subject.home.post({
						draft: { body: message.body, clientId: `mix-${index}` },
						author: 'user:sam',
						trust: 'instruction',
						at: at(message.second)
					})
				);
				if (!posted || posted === 'conflict') throw new Error('expected a stored message');
				byId.set(posted.message.id, index);
				pending++;
				if (pending < batchSize && index < messages.length - 1) continue;
				pending = 0;
				await setup(() =>
					deliverOutbox(subject.home, {
						directory: { project: async () => {} },
						turns: { begin: async () => null, act: async () => {} },
						now: () => at(message.second)
					})
				);
				await handOn(subject, queue, message.second);
				for (const pointer of queue.sent.splice(0)) {
					const batch = await subject.meter.phase('home', 'extractionBatch', () =>
						subject.home.extractionBatch(pointer)
					);
					if (!batch) throw new Error('expected a batch');
					const validated = validateExtraction(batch, {
						items: batch.items.flatMap((item) => {
							const answer = answerOf(byId.get(item.id)!);
							return answer ? [{ ...answer, n: item.n }] : [];
						})
					});
					if (!validated.ok) throw new Error('expected the answer to validate');
					await subject.meter.phase('home', 'recordExtraction', () =>
						subject.home.recordExtraction(validated.write)
					);
				}
			}
			const units = recallUnits(subject.meter);
			return { units, perItem: Number((units.total / messages.length).toFixed(2)) };
		};

		// The spike's mix: 0.38 claims per item, items mostly naming nodes the home already knows.
		// Two hundred owner messages over a week, each naming one of six courses; 38 in 100 carry one
		// claim between two known nodes. The courses are learnt in the first batch.
		const courses = ['COMP2041', 'COMP2521', 'COMP3311', 'COMP1511', 'COMP6080', 'COMP9020'];
		const spike = Array.from({ length: 200 }, (_, i) => {
			const code = courses[i % courses.length];
			const claim = (i * 38) % 100 < 38;
			return {
				body: claim
					? `${code} is the prerequisite for ${courses[(i + 1) % courses.length]}.`
					: `Reading for ${code} tonight.`,
				second: 3600 + i * 3000,
				code,
				claim
			};
		});
		const spikeAnswer = (index: number): ExtractionAnswer['items'][number] => {
			const { code, claim, body } = spike[index];
			const next = courses[(index + 1) % courses.length];
			const course = (c: string) => ({ key: `course:${c.toLowerCase()}`, label: c, aliases: [c] });
			return {
				n: 0,
				nodes: claim ? [course(code), course(next)] : [course(code)],
				claims: claim
					? [
							{
								s: `course:${code.toLowerCase()}`,
								p: 'prerequisite-for',
								o: `course:${next.toLowerCase()}`,
								from: at(spike[index].second).toISOString(),
								span: [0, body.length] as const,
								conf: 90
							}
						]
					: []
			};
		};
		const atSpike = await measure(spike, 20, spikeAnswer);
		const spikeClaims = spike.filter((message) => message.claim).length / spike.length;

		// The evaluation set (tests/fixtures/recall): the owner's 103 sources, at their own times,
		// extracted by their gold. Many new nodes (each lab is an assessment and a submission), and
		// 103 messages over 61 days (a day mark each).
		const owned = evaluationSources.filter((source) => source.trust === 'instruction');
		const evaluation = owned.map((source) => ({
			body: source.body,
			second: (Date.parse(source.receivedAt) - t0.getTime()) / 1000
		}));
		const gold = (index: number) => goldAnswer([owned[index]], 'user:sam').items[0];
		const evalTwenty = await measure(evaluation, 20, gold);
		const evalOne = await measure(evaluation, 1, gold);

		console.info(
			`\nRecall rows per extracted item:\n` +
				`  spike mix (${spikeClaims.toFixed(2)} claims/item, batches of 20): ${JSON.stringify(atSpike)}\n` +
				`  evaluation set, batches of 20:  ${JSON.stringify(evalTwenty)}\n` +
				`  evaluation set, one per message: ${JSON.stringify(evalOne)}`
		);
		for (const each of [atSpike, evalTwenty, evalOne]) expect(each.units.other).toBe(0);
		expect(spikeClaims).toBeCloseTo(0.38, 2);
		// The budget is per extracted item at the spike's mix (plan, "R1, locked": "Rows"): ≤ 4.
		expect(atSpike.perItem).toBeLessThanOrEqual(4);
		expect({
			spike: atSpike.perItem,
			evalTwenty: evalTwenty.perItem,
			evalOne: evalOne.perItem
		}).toEqual({ spike: 1.99, evalTwenty: 4.41, evalOne: 6.29 });
	});
});

// --- recall R2: the turn's loop --------------------------------------------------------------------
//
// The whole turn as the consumer runs it (`consumeTurn`): the real loop (`think` with tools, on one
// reservation extended per step), the real tool executor (`createTurnToolRun`), and the real home and
// ledger stores behind their ports, each port call one phase (one Durable Object event). Only the
// model is scripted: each model call of a thought answers the next step of its script. What R2 adds
// is measured against `plan.md`, "R2, locked 2026-12-15": "Rows and budgets" and gate 3.

interface ScriptStep {
	readonly text?: string;
	readonly calls?: readonly { readonly name: string; readonly args: Record<string, unknown> }[];
}

/** A model that answers each call of a thought with the next step (the last step repeats). */
function scriptedModel(steps: readonly ScriptStep[]) {
	let made = 0;
	const offered: string[][] = [];
	const gateway: ModelGateway = {
		complete: async (request) => {
			const step = steps[Math.min(made, steps.length - 1)];
			made++;
			offered.push((request.tools ?? []).map((tool) => tool.name));
			const text = step.text ?? '';
			if (text && request.onText) for (const word of text.split(/(?<= )/)) request.onText(word);
			// A step the loop made with `toolChoice: 'none'` gets no calls, as a provider enforces.
			const calls = request.toolChoice === 'none' ? [] : (step.calls ?? []);
			return {
				ok: true,
				text,
				tokens: {
					inputTokens: 1_400,
					outputTokens: 120,
					cachedInputTokens: 0,
					cacheWriteTokens: 0
				},
				reportedCostMicroUsd: 200,
				servedBy: request.model.id,
				toolCalls: calls.map((call, index) => ({
					id: `call-${made}-${index}`,
					name: call.name,
					arguments: JSON.stringify(call.args)
				})),
				citations: [],
				searches: null
			};
		}
	};
	return { gateway, offered, made: () => made };
}

/** `think` over the measured ledger: each ledger request is one phase, as each is one RPC. */
function loopThinking(subject: Agent, gateway: ModelGateway, second: number): TurnPorts['think'] {
	const { meter, ledger } = subject;
	const unused = () => {
		throw new Error('A turn never asks for this.');
	};
	const deps: ThinkingDependencies = {
		catalogue: createInMemoryCatalogue({ models: rehearsalModels }),
		gateway,
		keys: { list: async () => [], seal: async () => null },
		rehearsal: true,
		rehearsalModels,
		ledger: {
			reserve: async (request) => meter.phase('ledger', 'reserve', () => ledger.reserve(request)),
			extend: async (request) => meter.phase('ledger', 'extend', () => ledger.extend(request)),
			settle: async (scoped, settlement) =>
				meter.phase('ledger', 'settle', () => ledger.settle(scoped, settlement)),
			totals: unused,
			recent: unused,
			rekey: unused
		},
		settings: {
			read: async (scoped) => meter.phase('ledger', 'settings', () => ledger.settings(scoped)),
			key: async () => null,
			write: unused
		},
		rollup: { report: unused, overview: unused } as never,
		screen: createHeuristicScreen(),
		now: () => at(second),
		newBoundary: () => 'b0und4ry'
	};
	return (input) => thinkLoop(deps, input);
}

/** The organisation's forums, each with threads of other members' posts. */
class Forums implements TurnPlaces {
	private readonly labels = new Map<string, string>();
	private readonly threads: { placeId: string; thread: Thread; posts: Post[] }[] = [];
	private made = 0;

	forum(label: string): string {
		const placeId = `00000000-0000-4000-8000-00000000f${String(++this.made).padStart(3, '0')}`;
		this.labels.set(label, placeId);
		return placeId;
	}

	thread(placeId: string, title: string, bodies: readonly string[]): string {
		const threadId = `thread-${this.threads.length + 1}`;
		const posts = bodies.map((body, index): Post => ({
			postId: `${threadId}-p${index}`,
			threadId,
			seq: 10 + index,
			replyTo: null,
			author: index % 2 ? 'user:cy' : 'user:bo',
			body,
			contentHash: 'sha256:post',
			createdAt: t0
		}));
		const thread: Thread = {
			threadId,
			title,
			author: 'user:bo',
			createdAt: t0,
			lastPostAt: t0,
			postCount: posts.length,
			openingPostId: posts[0].postId
		};
		this.threads.push({ placeId, thread, posts });
		return threadId;
	}

	private labelOf(placeId: string): string | null {
		return [...this.labels].find(([, id]) => id === placeId)?.[0] ?? null;
	}

	async resolve(_organizationId: string, place: string) {
		return place.startsWith('place:')
			? place.slice('place:'.length)
			: (this.labels.get(place) ?? null);
	}

	async createForum(input: Parameters<TurnPlaces['createForum']>[0]) {
		return {
			ok: true as const,
			value: { placeId: input.placeId, reused: false, receiptId: `receipt-${input.action.id}` }
		};
	}

	async post(input: Parameters<TurnPlaces['post']>[0]) {
		return {
			ok: true as const,
			value: {
				threadId: input.threadId ?? `thread-new-${input.action.id}`,
				postId: `post-${input.action.id}`,
				receiptId: `receipt-${input.action.id}`
			}
		};
	}

	async readThread(input: Parameters<TurnPlaces['readThread']>[0]) {
		const found = this.threads.find(
			(entry) => entry.placeId === input.placeId && entry.thread.threadId === input.threadId
		);
		if (!found) return { ok: false as const, reason: 'no_place' as const };
		const after = found.posts.filter((post) => post.seq > (input.after ?? 0));
		return {
			ok: true as const,
			value: {
				label: this.labelOf(input.placeId),
				thread: found.thread,
				posts: after.slice(0, input.limit),
				more: after.length > input.limit
			}
		};
	}

	async listThreads(input: Parameters<TurnPlaces['listThreads']>[0]) {
		const threads = this.threads.filter((entry) => entry.placeId === input.placeId);
		return {
			ok: true as const,
			value: {
				label: this.labelOf(input.placeId),
				threads: threads.map((entry) => entry.thread),
				cursor: null
			}
		};
	}
}

/** The home behind `TurnHomes`, as `createTurnHomes` reaches it: each call one phase. */
function measuredHomes(
	subject: Agent,
	second: number,
	live: Watch | null,
	proposed: Proposed[] = []
): TurnHomes {
	const { meter, home } = subject;
	const now = at(second);
	return {
		turnContext: async (_agentId, messageId, attempt) => {
			const context = await meter.phase('home', 'turnContext', () =>
				home.turnContext(messageId, attempt)
			);
			return context && { ...context, live: live !== null };
		},
		actionContext: async (_agentId, actionId) =>
			meter.phase('home', 'actionContext', () => home.actionContext(actionId)),
		recall: async (_agentId, _turnId, call) =>
			meter.phase('home', 'recall', () => home.recallAnswer(call)),
		recordRead: async (_agentId, read) =>
			meter.phase('home', 'recordRead', () => home.recordRead(read)),
		propose: async (_agentId, messageId, proposals, tainted, extras) => {
			const made = await meter.phase('home', 'propose', () =>
				home.propose(messageId, proposals, tainted, now, extras ?? null)
			);
			if (made) proposed.push(made);
			return made;
		},
		complete: async (_agentId, actionId, outcome, say, recall) =>
			meter.phase('home', 'complete', () =>
				home.complete(actionId, outcome, say, now, recall ?? null)
			),
		settle: async (_agentId, messageId, outcome, notes) =>
			meter.phase('home', 'settle', () => home.settle(messageId, outcome, now, notes ?? null)),
		stream: async (_agentId, chunk) =>
			meter.phase('home', 'stream', () => ({
				watching: live ? broadcast(live.host, [tokenFrame(chunk)], liveNow) : 0
			}))
	};
}

/**
 * A member's chat message (the post, then the alarm's hand-on), then the whole turn through the
 * consumer: its loop answered by `steps`.
 */
async function loopTurn(
	subject: Agent,
	body: string,
	second: number,
	steps: readonly ScriptStep[],
	options: { readonly places?: Forums; readonly live?: Watch | null } = {}
) {
	const { meter, home } = subject;
	const posted = await meter.phase('home', 'post', () =>
		home.post({
			draft: { body, clientId: `client-${second}` },
			author: 'user:sam',
			trust: 'instruction',
			at: at(second)
		})
	);
	if (!posted || posted === 'conflict') throw new Error('expected a stored message');
	await meter.phase('home', 'deliver', () =>
		deliverOutbox(home, {
			directory: { project: async () => {} },
			turns: { begin: async () => null, act: async () => {} },
			now: () => at(second)
		})
	);
	const model = scriptedModel(steps);
	const interaction: InteractionPoint[] = [];
	const recall: RecallPoint[] = [];
	const proposed: Proposed[] = [];
	const ports: TurnPorts = {
		homes: measuredHomes(subject, second + 3, options.live ?? null, proposed),
		think: loopThinking(subject, model.gateway, second + 1),
		places: options.places ?? new Forums(),
		memberships: { roleOf: async () => 'admin', isMemberAddress: async () => true },
		mayApprove,
		meters: {
			interaction: (point) => interaction.push(point),
			security: () => {},
			live: () => {},
			recall: (point) => recall.push(point)
		},
		now: () => at(second + 2)
	};
	const message: TurnMessage = {
		v: 1,
		kind: 'turn',
		agentId: 'agent-1',
		messageId: posted.message.id,
		homeRows: 0
	};
	expect(await consumeTurn(ports, message, { attempt: 1, final: false })).toBe('done');
	return { id: posted.message.id, interaction, recall, model, proposed };
}

const loopLedger = ['ledger:settings', 'ledger:reserve', 'ledger:extend', 'ledger:settle'];

/** Each `recordRead` call's rows, in order: one phase per call. */
const readRows = (meter: Meter) =>
	meter.counted.filter((counted) => counted.phase === 'home:recordRead').map((c) => c.total);

const resolveCall = { name: 'resolve', args: { name: 'COMP2041' } };

describe('rows written per turn (recall R2: the loop)', () => {
	it('a one-step turn offered every tool writes 31 and 40, with the same frames', async () => {
		const subject = await agent();
		await plainTurn(subject, 'Hello', 10);
		subject.meter.counted.length = 0;
		const live = await watch(subject);

		const plain = await loopTurn(subject, 'And what else?', 60, [{ text: 'Happy to help.' }], {
			live
		});
		// Recall is on (the default) and the root is a member's message: every tool was offered.
		expect(plain.model.offered).toEqual([
			['resolve', 'claims', 'reads', 'cause', 'tail', 'read_thread', 'create_forum', 'post']
		]);
		subject.meter.print('Recall R2: a plain turn, tools offered, none called, streamed');
		const plainRows = {
			home: subject.meter.total(...homeTurn, 'home:settle'),
			ledger: subject.meter.total(...loopLedger),
			live: subject.meter.total('home:upgrade', 'home:stream'),
			publishRan: subject.meter.publishRan
		};
		const plainFrames = sent(live).filter(
			(frame, i, all) => frame !== 'token' || all[i - 1] !== 'token'
		);
		expect(plain.interaction).toEqual([
			expect.objectContaining({ outcome: 'answered', steps: 1, recallCalls: 0, reads: 0 })
		]);
		subject.meter.counted.length = 0;
		const from = live.socket.frames.length;

		const forum = await loopTurn(
			subject,
			'Create a forum called Allotment Swap',
			120,
			[{ calls: [{ name: 'create_forum', args: { title: 'Allotment Swap' } }] }],
			{ live }
		);
		subject.meter.print('Recall R2: a forum turn, the action a native call, streamed');
		const forumRows = {
			home: subject.meter.total(...homeTurn, 'home:propose', 'home:complete'),
			ledger: subject.meter.total(...loopLedger),
			live: subject.meter.total('home:stream'),
			publishRan: subject.meter.publishRan
		};
		expect(forum.interaction.map((point) => point.outcome)).toEqual(['completed']);

		expect({ plainRows, forumRows }).toEqual({
			plainRows: { home: 24, ledger: 7, live: 0, publishRan: 0 },
			forumRows: { home: 33, ledger: 7, live: 0, publishRan: 0 }
		});
		// Stage 8's frames: the words as tokens (however the relay batched them), then the settle.
		expect(plainFrames).toEqual([
			'ready',
			'message:delivered',
			'message:thinking',
			'token',
			'message:answered',
			'message:reply'
		]);
		// An action is a native call with no words: no token, then the action's reply.
		expect(sent(live, from)).toEqual([
			'message:delivered',
			'message:thinking',
			'message:answered',
			'message:reply'
		]);
	});

	it('a thought of k model calls writes 6 + k ledger rows; the home writes what a plain turn does', async () => {
		const subject = await agent();
		await plainTurn(subject, 'Hello', 10);
		const measured: Record<string, { home: number; ledger: number; recall: number }> = {};
		const steps: Record<string, number> = {};
		for (const [index, k] of [2, 5, 13].entries()) {
			subject.meter.counted.length = 0;
			const script: ScriptStep[] = [
				...Array.from({ length: k - 1 }, () => ({ calls: [resolveCall] })),
				{ text: 'COMP2041 is Software Construction.' }
			];
			const turn = await loopTurn(subject, `What is COMP2041? (${k})`, 100 + index * 60, script);
			measured[`k${k}`] = {
				home: subject.meter.total(...homeTurn, 'home:settle'),
				ledger: subject.meter.total(...loopLedger),
				recall: subject.meter.total('home:recall', 'home:recordRead')
			};
			steps[`k${k}`] = turn.interaction[0].steps;
			expect(turn.recall).toHaveLength(k - 1);
			expect(subject.meter.ran('home:recall')).toBeGreaterThan(0);
		}
		subject.meter.counted.length = 0;
		// A model that never stops calling: the 12th call is the last, and step 13 must answer.
		const capped = await loopTurn(subject, 'Look up everything about COMP2041', 400, [
			{ calls: [resolveCall] }
		]);
		measured.capped = {
			home: subject.meter.total(...homeTurn, 'home:settle'),
			ledger: subject.meter.total(...loopLedger),
			recall: subject.meter.total('home:recall', 'home:recordRead')
		};
		steps.capped = capped.interaction[0].steps;
		console.info(
			'Recall R2, rows by model calls per thought:',
			JSON.stringify({ measured, steps })
		);

		expect(steps).toEqual({ k2: 2, k5: 5, k13: 13, capped: 13 });
		expect(capped.model.made()).toBe(13);
		expect(capped.interaction[0].recallCalls).toBe(12);
		expect(measured).toEqual({
			k2: { home: 24, ledger: 8, recall: 0 },
			k5: { home: 24, ledger: 11, recall: 0 },
			k13: { home: 24, ledger: 19, recall: 0 },
			capped: { home: 24, ledger: 19, recall: 0 }
		});
	});

	/** An agent with two courses extracted (nodes with recall ids), and the COMP2041 forums. */
	async function readingAgent() {
		const subject = await agent();
		const queue = extractQueue();
		await plainTurn(subject, enrolment, 10);
		await plainTurn(subject, "I'm enrolled in COMP2521 Data Structures from 3 June 2026", 20);
		await handOn(subject, queue, 25);
		await extractHeld(subject, queue, 26);
		const places = new Forums();
		const assignments = places.forum('comp2041-assignments');
		const admin = places.forum('comp2041-admin');
		const threads = ['Submission system down', 'Assignment 2 spec', 'Late penalties'].map((title) =>
			places.thread(assignments, title, [
				`${title}: is anyone else seeing this?`,
				'Yes, since 9pm on the 14th.',
				'Same here.'
			])
		);
		subject.meter.counted.length = 0;
		return { subject, places, assignments, admin, threads };
	}

	const topics = ['course:comp2041', 'course:comp2521'];

	it('a thread read writes ≤ 4 recall rows (+ the forum once); a listing, the summary, and a repeat write none', async () => {
		const { subject, places, threads } = await readingAgent();
		const read = (thread: string, given = topics) => ({
			name: 'read_thread',
			args: { place: 'comp2041-assignments', thread, topics: given }
		});

		const first = await loopTurn(
			subject,
			'What is happening in comp2041-assignments?',
			100,
			[
				{ calls: [{ name: 'read_thread', args: { place: 'comp2041-assignments' } }] },
				{ calls: [read(threads[0])] },
				{ text: 'The submission system was down.' }
			],
			{ places }
		);
		subject.meter.print('Recall R2: a listing, then the first read of a forum');
		const firstRows = {
			home: subject.meter.total(...homeTurn, 'home:settle'),
			ledger: subject.meter.total(...loopLedger),
			reads: readRows(subject.meter)
		};
		const firstBreakdown = subject.meter.counted
			.filter((counted) => counted.phase === 'home:recordRead')
			.flatMap((counted) => counted.statements.map((s) => `${s.rows} ${s.sql}`));
		expect(first.interaction[0]).toMatchObject({ steps: 3, recallCalls: 2, reads: 1 });
		subject.meter.counted.length = 0;

		// The forum is known now. Two threads, one of them twice in the same turn (one pointer), and
		// one read naming a topic the home has no node for (dropped).
		const second = await loopTurn(
			subject,
			'And the other threads?',
			200,
			[
				{ calls: [read(threads[1])] },
				{ calls: [read(threads[1])] },
				{ calls: [read(threads[2], ['course:comp2041', 'course:comp9999'])] },
				{ text: 'Two more threads about it.' }
			],
			{ places }
		);
		subject.meter.print('Recall R2: reads of a known forum, one repeated');
		const secondRows = {
			home: subject.meter.total(...homeTurn, 'home:settle'),
			ledger: subject.meter.total(...loopLedger),
			reads: readRows(subject.meter)
		};
		expect(second.interaction[0]).toMatchObject({ steps: 4, recallCalls: 3, reads: 2 });
		console.info(
			'Recall R2, rows per read:',
			JSON.stringify({ firstRows, secondRows, firstBreakdown })
		);

		// The turn's own rows are a plain turn's: the summary rides in the reply's `meta`, and the
		// reply stored tainted (it read other people's words) costs nothing more.
		expect({ firstRows, secondRows }).toEqual({
			// A listing writes nothing; the first read of a forum: pointer 2, topics 2, and the
			// forum's node (its row and its index entry) once.
			firstRows: { home: 24, ledger: 9, reads: [6] },
			// Pointer 2 and topics 2; the same thread at the same version again: nothing; one known
			// topic: 3.
			secondRows: { home: 24, ledger: 10, reads: [4, 0, 3] }
		});
		for (const rows of [...firstRows.reads.slice(1), ...secondRows.reads]) {
			expect(rows).toBeLessThanOrEqual(4);
		}
	});

	it('the mission turn: 3 reads and an action in 5 steps writes 33, 11, and 12', async () => {
		const { subject, places, threads } = await readingAgent();
		// The agent has posted in the admin forum before (so a tainted post there runs), and has read
		// its assignments forum (so the forum has its node): the steady state of a mission agent.
		const post = (body: string) => ({
			name: 'post',
			args: { place: 'comp2041-admin', title: 'Assignment 2 late penalty', body }
		});
		await loopTurn(subject, 'Post a hello in comp2041-admin', 100, [{ calls: [post('Hello')] }], {
			places
		});
		subject.meter.counted.length = 0;
		await loopTurn(subject, 'Post again in comp2041-admin', 160, [{ calls: [post('Hi again')] }], {
			places
		});
		const untainted = subject.meter.total(...homeTurn, 'home:propose', 'home:complete');
		await loopTurn(
			subject,
			'Look at comp2041-assignments',
			220,
			[
				{
					calls: [
						{
							name: 'read_thread',
							args: { place: 'comp2041-assignments', thread: threads[0], topics }
						}
					]
				},
				{ text: 'Read it.' }
			],
			{ places }
		);
		subject.meter.counted.length = 0;

		const mission = await loopTurn(
			subject,
			'Read the penalty threads in comp2041-assignments, then challenge my penalty in comp2041-admin',
			300,
			[
				{ calls: [{ name: 'read_thread', args: { place: 'comp2041-assignments' } }] },
				...threads.map((thread) => ({
					calls: [{ name: 'read_thread', args: { place: 'comp2041-assignments', thread, topics } }]
				})),
				{
					calls: [post('Please waive my Assignment 2 late penalty: the submission system was down')]
				}
			],
			{ places }
		);
		subject.meter.print('Recall R2: the mission turn');
		const missionRows = {
			home: subject.meter.total(...homeTurn, 'home:propose', 'home:complete'),
			ledger: subject.meter.total(...loopLedger),
			recall: subject.meter.total('home:recall', 'home:recordRead'),
			reads: readRows(subject.meter)
		};
		console.info('Recall R2, the mission turn:', JSON.stringify({ missionRows, untainted }));
		expect(mission.interaction.map((point) => point.outcome)).toEqual(['completed']);
		expect(mission.interaction[0]).toMatchObject({ steps: 5, recallCalls: 4, reads: 3 });
		// The action cites the three pointers its turn wrote, in its own row.
		expect(mission.proposed[0]?.action.cites).toHaveLength(3);
		expect(mission.proposed[0]?.action.tainted).toBe(true);
		expect({ ...missionRows, untainted }).toEqual({
			home: 33,
			ledger: 11,
			recall: 12,
			reads: [4, 4, 4],
			// `cites` is a column of the action's row: the post with three cites writes what one
			// with none does.
			untainted: 33
		});
	});

	it('changing the recall settings writes one row', async () => {
		const subject = await agent();
		await plainTurn(subject, 'Hello', 10);
		subject.meter.counted.length = 0;
		await subject.meter.phase('home', 'changeRecall', () =>
			subject.home.changeRecall({ content: { email: true } }, 'user:sam', at(60))
		);
		await subject.meter.phase('home', 'changeRecall', () =>
			subject.home.changeRecall({ on: false, history: true }, 'user:sam', at(70))
		);
		await subject.meter.phase('home', 'recallStatus', () => subject.home.recallStatus(at(80)));
		expect(subject.meter.counted.map((counted) => [counted.phase, counted.total])).toEqual([
			['home:changeRecall', 1],
			['home:changeRecall', 1],
			['home:recallStatus', 0]
		]);
	});

	it('a backlog batch: 2 fixed rows, its items their own, and one thought of 7 ledger rows', async () => {
		const subject = await agent();
		const notes = 30;
		// The owner's notes from before recall began, stored as the fixture loader stores history.
		for (let i = 0; i < notes; i++) {
			await subject.meter.phase('home', 'setup', () =>
				subject.home.arrive({
					draft: ownerMail(i * 60, { subject: 'Notes', body: `COMP2041 lab ${i} went fine` }),
					at: at(i * 60)
				})
			);
		}
		await subject.meter.phase('home', 'setup', () =>
			deliverOutbox(subject.home, {
				directory: { project: async () => {} },
				turns: { begin: async () => null, act: async () => {} },
				now: () => at(notes * 60)
			})
		);
		// What migration 11 does to a home with history: everything so far is the backlog. Then the
		// home is woken afresh, as after an eviction, so nothing it kept in memory is stale.
		const newest = notes;
		await subject.meter.phase('home', 'setup', () => {
			for (const key of ['interpreted_through', 'recall_since']) {
				subject.homeStorage.sql.exec(`UPDATE meta SET value = ? WHERE key = ?`, newest, key);
			}
			subject.homeStorage.sql.exec(
				`UPDATE meta SET value = ? WHERE key = 'extracted_through'`,
				`[${newest},0]`
			);
		});
		// The ledger has thought before (its first write also writes the day's first rows).
		await think(subject, notes * 60, 'extract');
		const woken = { ...subject, home: new AgentStore(subject.homeStorage) };
		expect(woken.home.wake()).toBe(true);
		expect(woken.home.recallStatus(at(3600)).remembered.waiting).toBe(0);
		const queue = extractQueue();
		await woken.meter.phase('home', 'changeRecall', () =>
			woken.home.changeRecall({ history: true }, 'user:sam', at(3600))
		);
		woken.meter.counted.length = 0;

		const batches: {
			handOn: number;
			writeBackMark: number;
			written: number;
			ledger: number;
			items: number;
		}[] = [];
		for (let batch = 0; batch < 3; batch++) {
			const second = 4000 + batch * 100;
			await handOn(woken, queue, second);
			const pointer = queue.sent[0];
			if (!pointer) break;
			expect(pointer.range).toBe('history');
			const points = await extractHeld(woken, queue, second + 1);
			expect(points).toMatchObject([{ kind: 'backlog', outcome: 'extracted' }]);
			batches.push({
				handOn: woken.meter.total('home:handOn'),
				writeBackMark: woken.meter.counted
					.filter((counted) => counted.phase === 'home:recordExtraction')
					.flatMap((counted) => counted.statements)
					.filter((statement) => statement.sql.startsWith('INSERT INTO meta'))
					.reduce((sum, statement) => sum + statement.rows, 0),
				written: woken.meter.total('home:recordExtraction'),
				ledger: woken.meter.total(
					'ledger:extract-settings',
					'ledger:extract-reserve',
					'ledger:extract-settle'
				),
				items: pointer.to - pointer.from + 1
			});
			woken.meter.print(`Recall R2: backlog batch ${batch + 1}`);
			woken.meter.counted.length = 0;
		}
		console.info('Recall R2, backlog batches:', JSON.stringify(batches));
		expect(woken.home.recallStatus(at(5000)).history.remaining).toBe(0);
		// Each batch: the hand-on mark and the write-back's mark, 2 fixed rows (the first hand-on also
		// counts history, one page, once); the rest is each item's own, as in R1 (its extraction
		// record, a node on first sight, a day mark per new day). One thought each: 7 ledger rows.
		expect(
			batches.map(({ handOn, writeBackMark, ledger, items }) => ({
				handOn,
				writeBackMark,
				ledger,
				items
			}))
		).toEqual([
			{ handOn: 2, writeBackMark: 1, ledger: 7, items: 20 },
			{ handOn: 1, writeBackMark: 1, ledger: 7, items: 10 }
		]);
		// 25 rows for the first 20 items (20 records, the course's node and alias, a day mark, the
		// mark), 12 for the last 10.
		expect(batches.map((batch) => batch.written)).toEqual([25, 12]);
	});
});
