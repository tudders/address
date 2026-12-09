import { DatabaseSync } from 'node:sqlite';

import type { SqlStorage } from './sql';

/**
 * For tests: Node's SQLite standing in for Durable Object storage's `sql.exec` and
 * `transactionSync`, with the same engine as the Workers runtime. Never imported by the app.
 */
export function memoryStorage(
	db = new DatabaseSync(':memory:')
): SqlStorage & { db: DatabaseSync } {
	return {
		db,
		sql: {
			exec<T>(query: string, ...bindings: (string | number | null)[]) {
				const statement = db.prepare(query);
				const rows = (
					statement.columns().length > 0
						? statement.all(...bindings)
						: (statement.run(...bindings), [])
				) as T[];
				return { toArray: () => rows };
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
