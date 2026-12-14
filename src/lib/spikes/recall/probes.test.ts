import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import workerScript from './probes.worker.js?raw';

declare module 'vitest' {
	interface TaskMeta {
		probe?: unknown;
	}
}

// Probes that settle the two measurement disagreements between the recall spike and the scan audit
// (features/agents/recall/docs/plan.md, "Against the scan budget"; docs/architecture/scan-budget.md).
// Each fact is measured in both harnesses, in one Miniflare with the options both use: `Probe`
// measures as the spike's objects do, and `Replay` is scan-guard.test.ts's replay object with the
// clock read around each statement. About 4 s.
//
// 1. workerd's clock inside one request: before and after synchronous work, and across awaits.
// 2. FTS5's rows read: `MATCH ... AND rowid > ?` and `rowid < ?` over 100,000 items with 5,000
//    matches, for bounds that keep 50 matches and all of them, and the unbounded first page.

type Step = { name: string; dateMs: number; perfMs: number };
type Replayed = { read: number; plan: string[] | null; dateMs: number; perfMs: number };
type Entry = { t: 'sql'; q: string; b: (string | number)[] } | { t: 'begin' } | { t: 'commit' };

let mf: Miniflare;

async function post<T>(path: string, body: unknown): Promise<T> {
	const response = await mf.dispatchFetch(`http://probe/${path}`, {
		method: 'POST',
		body: JSON.stringify(body)
	});
	const text = await response.text();
	if (!response.ok) throw new Error(text);
	return JSON.parse(text) as T;
}

const sql = (q: string, ...b: (string | number)[]): Entry => ({ t: 'sql', q, b });

beforeAll(() => {
	// The options recall.test.ts and scan-guard.test.ts both use.
	mf = new Miniflare({
		compatibilityDate: '2026-07-10',
		modules: true,
		script: workerScript,
		durableObjects: {
			PROBE: { className: 'Probe', useSQLite: true },
			REPLAY: { className: 'Replay', useSQLite: true }
		}
	});
});
afterAll(() => mf?.dispose());

describe('probe 1: the clock inside one request', () => {
	const inserts = 50_000;
	const cteRows = 2_000_000;

	it("moves during synchronous work in the spike's harness", async ({ task }) => {
		const { integerClock, steps } = await post<{ integerClock: boolean; steps: Step[] }>(
			'probe/clock',
			{ op: 'clock', inserts, cteRows, spins: 50_000_000 }
		);
		task.meta.probe = steps;
		console.table(steps);
		const [jsLoop, insertLoop, cte, pointRead, microtask, timer] = steps;
		// Whole milliseconds, and both clocks move with no I/O and no await: a JS loop with no SQL,
		// a loop of statements, and one long statement.
		expect(integerClock).toBe(true);
		for (const step of [jsLoop, insertLoop, cte, microtask]) {
			expect(step.perfMs).toBeGreaterThan(20);
			expect(Math.abs(step.dateMs - step.perfMs)).toBeLessThanOrEqual(2);
		}
		// A fast statement is under the resolution, so it reads as 0.
		expect(pointRead.perfMs).toBeLessThanOrEqual(1);
		expect(timer.perfMs).toBeGreaterThanOrEqual(49);
	});

	it("moves during synchronous work in the scan guard's harness", async ({ task }) => {
		const log: Entry[] = [
			sql(`CREATE TABLE t (n INTEGER PRIMARY KEY, body TEXT NOT NULL)`),
			{ t: 'begin' },
			...Array.from({ length: inserts }, () =>
				sql(`INSERT INTO t (body) VALUES (?)`, 'x'.repeat(100))
			),
			{ t: 'commit' },
			sql(
				`WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ?) SELECT sum(x) AS s FROM c`,
				cteRows
			),
			sql(`SELECT n FROM t WHERE n = 1`)
		];
		const out = await post<Replayed[]>('replay/clock', { log, measure: true });
		const insertsOut = out.slice(1, 1 + inserts);
		const summary = {
			insertsPerfMs: insertsOut.reduce((sum, row) => sum + row.perfMs, 0),
			insertsReadingZero: insertsOut.filter((row) => row.perfMs === 0).length,
			ctePerfMs: out[1 + inserts].perfMs,
			pointReadPerfMs: out[2 + inserts].perfMs
		};
		task.meta.probe = summary;
		console.log('clock, scan guard harness', JSON.stringify(summary));
		// The same: one long statement moves the clock; each fast statement reads as 0 or 1, so the
		// loop's time shows only as the sum of the ticks that happened to land inside a statement.
		expect(summary.ctePerfMs).toBeGreaterThan(20);
		expect(summary.pointReadPerfMs).toBeLessThanOrEqual(1);
		expect(summary.insertsReadingZero).toBeGreaterThan(inserts * 0.9);
		expect(summary.insertsPerfMs).toBeGreaterThan(20);
	});
});

describe('probe 2: FTS5 rows read against a rowid bound', () => {
	// 100,000 items; every 20th says "penalty", so 5,000 match, at rowids 20, 40, ..., 100,000.
	// The schema is the home's item_fts (inbox-schema.ts): external content, porter, no columnsize.
	const seed = [
		`CREATE TABLE item (n INTEGER PRIMARY KEY, subject TEXT, body TEXT NOT NULL)`,
		`CREATE VIRTUAL TABLE item_fts USING fts5(
			subject, body,
			content = 'item', content_rowid = 'n',
			tokenize = 'porter unicode61 remove_diacritics 2',
			columnsize = 0
		)`,
		`CREATE TRIGGER item_fts_insert AFTER INSERT ON item BEGIN
			INSERT INTO item_fts (rowid, subject, body) VALUES (new.n, new.subject, new.body);
		END`,
		`INSERT INTO item (n, subject, body)
		 WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 100000)
		 SELECT x, 'item ' || x,
		        CASE WHEN x % 20 = 0 THEN 'a late penalty notice ' || x ELSE 'an ordinary note ' || x END
		 FROM c`
	];
	const fts = `SELECT rowid FROM item_fts WHERE item_fts MATCH ?`;
	const inbox = `SELECT i.n FROM item_fts JOIN item i ON i.n = item_fts.rowid WHERE item_fts MATCH ?`;
	const page = `${inbox} AND item_fts.rowid < ? ORDER BY item_fts.rowid DESC LIMIT 21`;
	// [name, query, bound, rows returned, rows read]. The measured rule: FTS5 reads every match from
	// the end its order starts at until the LIMIT is filled or the matches run out. A rowid bound,
	// on either side and though the plan shows FTS5 taking it (`M2<`, `M2>`), skips nothing and
	// stops nothing. With no LIMIT, every match is read.
	const cases: [string, string, number | null, number, number][] = [
		['first page', `${fts} ORDER BY rowid DESC LIMIT 20`, null, 20, 19],
		['count(*)', `SELECT count(*) FROM item_fts WHERE item_fts MATCH ?`, null, 1, 5000],
		['> keeps 50, desc', `${fts} AND rowid > ? ORDER BY rowid DESC LIMIT 20`, 99_000, 20, 19],
		['> keeps 50, desc, no limit', `${fts} AND rowid > ? ORDER BY rowid DESC`, 99_000, 50, 5000],
		['> keeps 50, asc', `${fts} AND rowid > ? ORDER BY rowid ASC LIMIT 20`, 99_000, 20, 4969],
		['> keeps 50, no order or limit', `${fts} AND rowid > ?`, 99_000, 50, 5000],
		['>= keeps 50, asc', `${fts} AND rowid >= ? ORDER BY rowid ASC LIMIT 20`, 99_001, 20, 4969],
		['> keeps all, desc', `${fts} AND rowid > ? ORDER BY rowid DESC LIMIT 20`, 0, 20, 19],
		['< keeps 50, desc', `${fts} AND rowid < ? ORDER BY rowid DESC LIMIT 20`, 1_001, 20, 4969],
		['<= keeps 50, desc', `${fts} AND rowid <= ? ORDER BY rowid DESC LIMIT 20`, 1_000, 20, 4969],
		['< keeps 50, asc', `${fts} AND rowid < ? ORDER BY rowid ASC LIMIT 20`, 1_001, 20, 19],
		['< keeps 50, asc, no limit', `${fts} AND rowid < ? ORDER BY rowid ASC`, 1_001, 50, 5000],
		['< keeps all, desc', `${fts} AND rowid < ? ORDER BY rowid DESC LIMIT 20`, 100_001, 20, 19],
		// The inbox's search (agent-store.ts), newest first, 21 a page, joined to item.
		['inbox page 1', `${inbox} ORDER BY item_fts.rowid DESC LIMIT 21`, null, 21, 41],
		['inbox page 2 (depth 20)', page, 99_600, 21, 62],
		['inbox page 126 (depth 2,500)', page, 50_000, 21, 2542],
		['inbox last page (depth 4,990)', page, 200, 9, 5009]
	];
	const queries = cases.map(([, q, bound]) => ({
		q,
		b: bound === null ? ['penalty'] : ['penalty', bound]
	}));

	it('reads every match before the LIMIT fills, whatever the bound, in both harnesses', async ({
		task
	}) => {
		const probe = await post<{ rowsRead: number; returned: number; plan: string[] }[]>(
			'probe/fts',
			{ op: 'run', seed, queries }
		);
		await post('replay/fts', { log: seed.map((q) => sql(q)), measure: false });
		const replay = await post<Replayed[]>('replay/fts', {
			log: queries.map(({ q, b }) => sql(q, ...b)),
			measure: true
		});
		const table = cases.map(([name], k) => ({
			name,
			returned: probe[k].returned,
			spike: probe[k].rowsRead,
			guard: replay[k].read,
			plan: probe[k].plan.join(' | ')
		}));
		task.meta.probe = table;
		console.table(table);
		expect(table.map((row) => [row.name, row.returned, row.spike])).toEqual(
			cases.map(([name, , , returned, rowsRead]) => [name, returned, rowsRead])
		);
		expect(table.map((row) => row.guard)).toEqual(table.map((row) => row.spike));
		// FTS5 took the bound into its plan in every bounded case, and read the rows anyway.
		for (const row of table.filter((_, k) => cases[k][2] !== null))
			expect(row.plan).toMatch(/VIRTUAL TABLE INDEX \d+:M2[<>]/);
	});
});
