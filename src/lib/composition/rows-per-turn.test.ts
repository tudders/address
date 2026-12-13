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
import { newHookSecret, signV1 } from '$lib/modules/agents/adapters/cloudflare/hook-signature';
import { placeIdOf } from '$lib/modules/agents/domain/action';
import type { ItemDraft } from '$lib/modules/agents/domain/item';
import { liveRules } from '$lib/modules/agents/domain/live';
import type { MessageAnswering } from '$lib/modules/agents/domain/message';
import type { ResolvedProposal } from '$lib/modules/agents/domain/proposal';
import type { LedgerScope } from '$lib/modules/thinking/domain/agent';
import type { ModelProfile } from '$lib/modules/thinking/domain/model';
import { LedgerStore } from '$lib/modules/thinking/adapters/cloudflare/ledger-store';
import { memoryStorage as ledgerMemory } from '$lib/modules/thinking/adapters/cloudflare/memory-storage';
import { RollupStore } from '$lib/modules/thinking/adapters/cloudflare/rollup-store';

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
	readonly statements: { readonly rows: number; readonly sql: string }[];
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
			.map((entry, index) => ({ rows: written[index], sql: summary(entry.q) }))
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

const haiku: ModelProfile = {
	id: 'anthropic/claude-haiku-5.5',
	name: 'Claude Haiku 5.5',
	host: 'openrouter',
	maker: 'anthropic',
	contextWindow: 200_000,
	maxOutputTokens: 8_192,
	capabilities: [],
	pricing: { input: 100_000, output: 500_000, cachedInput: 10_000, cacheWrite: 100_000 }
};

const scope: LedgerScope = { organizationId: 'org-a', agent: { id: 'agent-1', name: 'Scout' } };

let placeIds = 0;

/** A home and a ledger (and the organisation's rollup) for one agent, born, with nothing said yet. */
async function agent() {
	const meter = new Meter();
	const home = new AgentStore(
		meter.storage('home', homeMemory()),
		undefined,
		() => `00000000-0000-4000-8000-${String(++placeIds).padStart(12, '0')}`
	);
	const ledger = new LedgerStore(meter.storage('ledger', ledgerMemory()) as never);
	const rollup = new RollupStore(meter.storage('rollup', ledgerMemory()) as never);
	await meter.phase('home', 'birth', () => home.birth(birth));
	await meter.phase('ledger', 'migrate', () => ledger.migrate());
	await meter.phase('rollup', 'migrate', () => rollup.migrate());
	meter.counted.length = 0;
	return { meter, home, ledger, rollup };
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

/** One model call: reserve, then settle as answered (stage 6 step 4). */
async function think({ meter, ledger }: Agent, second: number) {
	const version = await meter.phase('ledger', 'settings', () => ledger.settings(scope).version);
	const reservation = await meter.phase('ledger', 'reserve', () =>
		ledger.reserve({
			...scope,
			task: 'plan',
			causeId: 'message',
			chain: [haiku],
			settingsVersion: version,
			rehearsal: true,
			cap: 1_000_000,
			inputTokens: 1_500,
			maxOutputTokens: 1_000,
			at: at(second)
		})
	);
	if (!reservation.ok) throw new Error('expected a reservation');
	await meter.phase('ledger', 'settle', () =>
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
