import { DatabaseSync } from 'node:sqlite';

import type { SqlStorage } from './sql';

/**
 * For tests: Node's SQLite standing in for Durable Object storage's `sql.exec` and
 * `transactionSync`, with the same engine as the Workers runtime. Never imported by the app.
 * `rowsWritten` is the rows a statement changed (Node does not count index writes, the runtime
 * does), and `databaseSize` is pages times page size, as the runtime reports it.
 */
export function memoryStorage(
	db = new DatabaseSync(':memory:')
): SqlStorage & { db: DatabaseSync } {
	return {
		db,
		sql: {
			exec<T>(query: string, ...bindings: (string | number | null)[]) {
				const statement = db.prepare(query);
				let rowsWritten = 0;
				const rows = (
					statement.columns().length > 0
						? statement.all(...bindings)
						: ((rowsWritten = Number(statement.run(...bindings).changes)), [])
				) as T[];
				return { toArray: () => rows, rowsWritten };
			},
			get databaseSize() {
				const pragma = (name: string) =>
					Number((db.prepare(`PRAGMA ${name}`).get() as Record<string, number>)[name]);
				return pragma('page_count') * pragma('page_size');
			}
		} as SqlStorage['sql'],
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
