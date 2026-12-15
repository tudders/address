import { Miniflare } from 'miniflare';

// Rows read, as the platform counts them, for the answer eval (recall R2). Node's SQLite cannot
// count rows read, so a home's statements are replayed, in order, inside a SQLite-backed Durable
// Object in workerd, as `recall-store.test.ts` and `scan-guard.test.ts` do: the home's build once,
// unmeasured, and then each recall call's statements, measured. A recall answer writes nothing, so
// every question's calls replay against the same built home.

type SqlValue = string | number | null;
export type ReplayEntry =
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
				const cursor = sql.exec(entry.q, ...entry.b);
				cursor.toArray();
				if (measure) out.push(cursor.rowsRead);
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

export interface Replay {
	/** Replays a home's build log into the object `name`, unmeasured. */
	build(name: string, log: readonly ReplayEntry[]): Promise<void>;
	/** Replays statements (no transactions) into `name` and answers the rows each read. */
	measure(name: string, statements: readonly { q: string; b: SqlValue[] }[]): Promise<number[]>;
	dispose(): Promise<void>;
}

/**
 * workerd starts on first use, not here: an answer run takes many minutes, and a workerd started at
 * its beginning can be stopped under it (a preview restart stops every workerd on the machine).
 */
export async function createReplay(): Promise<Replay> {
	let started: Miniflare | null = null;
	const runtime = async () => {
		if (!started) {
			started = new Miniflare({
				compatibilityDate: '2026-07-10',
				modules: true,
				script: replayWorker,
				durableObjects: { REPLAY: { className: 'Replay', useSQLite: true } }
			});
			await started.ready;
		}
		return started;
	};
	const send = async (name: string, log: readonly ReplayEntry[], measure: boolean) => {
		const response = await (
			await runtime()
		).dispatchFetch(`http://replay/${name}`, {
			method: 'POST',
			body: JSON.stringify({ log, measure })
		});
		if (!response.ok) throw new Error(`replay failed: ${await response.text()}`);
		return (await response.json()) as number[];
	};
	return {
		async build(name, log) {
			// In chunks that end outside a transaction, so no request is too large.
			let chunk: ReplayEntry[] = [];
			let depth = 0;
			for (const entry of log) {
				chunk.push(entry);
				if (entry.t === 'begin') depth++;
				if (entry.t === 'commit' || entry.t === 'rollback') depth--;
				if (depth === 0 && chunk.length >= 4000) {
					await send(name, chunk, false);
					chunk = [];
				}
			}
			if (chunk.length > 0) await send(name, chunk, false);
		},
		async measure(name, statements) {
			if (statements.length === 0) return [];
			return await send(
				name,
				statements.map((statement) => ({ t: 'sql' as const, ...statement })),
				true
			);
		},
		dispose: async () => {
			await started?.dispose();
		}
	};
}
