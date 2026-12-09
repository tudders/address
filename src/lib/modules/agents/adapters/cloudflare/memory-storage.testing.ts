import { DatabaseSync } from 'node:sqlite';

import type { AgentStorage } from './agent-store';

// For tests only. The AgentHome Durable Object is a thin RPC shell over AgentStore, so tests run the
// store's real SQL against Node's SQLite, standing in for Durable Object storage's `sql.exec` and
// `transactionSync`, with the same engine (FTS5 included) as the Workers runtime.
export function memoryStorage(db = new DatabaseSync(':memory:')): AgentStorage & {
	db: DatabaseSync;
} {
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
