import { DatabaseSync } from 'node:sqlite';

import type { AgentStorage } from './agent-store';

// For tests only. The AgentHome Durable Object is a thin RPC shell over AgentStore, so tests run the
// store's real SQL against Node's SQLite, standing in for Durable Object storage's `sql.exec` and
// `transactionSync`, with the same engine (FTS5 included) as the Workers runtime.
//
// `rowsWritten` is SQLite's change count for the statement (or the rows a `RETURNING` statement
// gave back), which is close to, not the same as, what Durable Objects bill: the platform also counts
// index and trigger writes. Good enough for tests that the meters move; the real numbers come from
// preview.
export function memoryStorage(db = new DatabaseSync(':memory:')): AgentStorage & {
	db: DatabaseSync;
	/** Every statement the store ran, with what it wrote, so a test can see which ones wrote. */
	statements: { query: string; bindings: (string | number | null)[]; rowsWritten: number }[];
} {
	const statements: { query: string; bindings: (string | number | null)[]; rowsWritten: number }[] =
		[];
	return {
		db,
		statements,
		sql: {
			exec<T>(query: string, ...bindings: (string | number | null)[]) {
				const statement = db.prepare(query);
				let rowsWritten = 0;
				let rows: T[];
				if (statement.columns().length > 0) {
					rows = statement.all(...bindings) as T[];
					if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(query)) rowsWritten = rows.length;
				} else {
					rowsWritten = Number(statement.run(...bindings).changes);
					rows = [];
				}
				statements.push({ query, bindings, rowsWritten });
				return { toArray: () => rows, rowsWritten };
			},
			get databaseSize() {
				const page = db.prepare('PRAGMA page_size').get() as { page_size: number };
				const count = db.prepare('PRAGMA page_count').get() as { page_count: number };
				return page.page_size * count.page_count;
			}
		} as AgentStorage['sql'],
		transactionSync(closure) {
			db.exec('BEGIN');
			try {
				const result = closure();
				db.exec('COMMIT');
				return result;
			} catch (error) {
				db.exec('ROLLBACK');
				throw error;
			}
		}
	};
}
