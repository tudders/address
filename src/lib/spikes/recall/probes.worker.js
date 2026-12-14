// Probes that settle the two measurement disagreements between the recall spike and the scan audit
// (features/agents/recall/docs/plan.md, "Against the scan budget"; docs/architecture/scan-budget.md).
// Two Durable Object classes, one per harness, each run in the same Miniflare:
//
// - `Probe` measures as the spike's `RecallHome` does: one request, `await request.json()`, then
//   synchronous SQL with the clock read around each step.
// - `Replay` is scan-guard.test.ts's replay object, unchanged except that it also reads the clock
//   around each statement it runs.

const mark = (steps, name, work) => {
	const date = Date.now();
	const perf = performance.now();
	const result = work();
	steps.push({ name, dateMs: Date.now() - date, perfMs: performance.now() - perf, result });
};

export class Probe {
	constructor(state) {
		this.storage = state.storage;
		this.sql = state.storage.sql;
	}

	async fetch(request) {
		const input = await request.json();
		try {
			return Response.json(await this[input.op](input));
		} catch (error) {
			return new Response(String(error?.stack ?? error), { status: 500 });
		}
	}

	/** The clock before and after synchronous work, then across awaits with and without I/O. */
	async clock({ inserts, cteRows, spins }) {
		const sql = this.sql;
		const steps = [];
		const resolution = performance.now();
		sql.exec(`CREATE TABLE IF NOT EXISTS t (n INTEGER PRIMARY KEY, body TEXT NOT NULL)`);
		mark(steps, 'JS loop, no SQL', () => {
			let x = 0;
			for (let i = 0; i < spins; i++) x = (x + i * 7) % 1_000_003;
			return x;
		});
		mark(steps, `${inserts} INSERTs in one transactionSync`, () =>
			this.storage.transactionSync(() => {
				for (let i = 0; i < inserts; i++)
					sql.exec(`INSERT INTO t (body) VALUES (?)`, 'x'.repeat(100));
				return inserts;
			})
		);
		mark(
			steps,
			`one statement: a recursive CTE of ${cteRows} rows`,
			() =>
				sql
					.exec(
						`WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ?) SELECT sum(x) AS s FROM c`,
						cteRows
					)
					.one().s
		);
		mark(steps, 'one point read', () => sql.exec(`SELECT n FROM t WHERE n = 1`).toArray().length);

		// Awaits: a microtask (no I/O), then a timer and a storage read (I/O).
		const awaited = async (name, work) => {
			const date = Date.now();
			const perf = performance.now();
			await work();
			steps.push({ name, dateMs: Date.now() - date, perfMs: performance.now() - perf });
		};
		await awaited('JS loop, then await a resolved promise', async () => {
			let x = 0;
			for (let i = 0; i < spins; i++) x = (x + i * 7) % 1_000_003;
			await Promise.resolve(x);
		});
		await awaited('await a 50 ms timer', () => new Promise((resolve) => setTimeout(resolve, 50)));
		await awaited('await storage.get', () => this.storage.get('absent'));
		return { integerClock: Number.isInteger(resolution), steps };
	}

	/** Runs SQL as the spike does, recording rows read, rows returned, and the plan. */
	run({ seed, queries }) {
		for (const query of seed) this.sql.exec(query);
		return queries.map(({ q, b }) => {
			const plan = this.sql
				.exec(`EXPLAIN QUERY PLAN ${q}`, ...b)
				.toArray()
				.map((row) => row.detail);
			const cursor = this.sql.exec(q, ...b);
			const rows = cursor.toArray();
			return { rowsRead: cursor.rowsRead, returned: rows.length, plan };
		});
	}
}

// scan-guard.test.ts's replay object, with the clock read around each statement.
export class Replay {
	constructor(state) {
		this.storage = state.storage;
	}
	async fetch(request) {
		const { log, measure } = await request.json();
		const sql = this.storage.sql;
		const out = [];
		let i = 0;
		const run = () => {
			while (i < log.length) {
				const entry = log[i++];
				if (entry.t === 'begin') {
					this.storage.transactionSync(run);
					continue;
				}
				if (entry.t === 'commit') return;
				if (entry.t === 'rollback') throw new Error('a recorded transaction rolled back');
				let plan = null;
				if (measure && /^\s*(SELECT|WITH|UPDATE|DELETE|INSERT)\b/i.test(entry.q)) {
					try {
						plan = sql
							.exec('EXPLAIN QUERY PLAN ' + entry.q, ...entry.b)
							.toArray()
							.map((row) => row.detail);
					} catch (error) {
						plan = ['EXPLAIN failed: ' + error.message];
					}
				}
				const date = Date.now();
				const perf = performance.now();
				const cursor = sql.exec(entry.q, ...entry.b);
				cursor.toArray();
				const dateMs = Date.now() - date;
				const perfMs = performance.now() - perf;
				if (measure)
					out.push({
						read: cursor.rowsRead,
						written: cursor.rowsWritten,
						plan,
						dateMs,
						perfMs
					});
			}
		};
		run();
		return Response.json(out);
	}
}

export default {
	async fetch(request, env) {
		const [kind, name] = new URL(request.url).pathname.slice(1).split('/');
		const namespace = kind === 'replay' ? env.REPLAY : env.PROBE;
		return namespace.get(namespace.idFromName(name)).fetch(request);
	}
};
