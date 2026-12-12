// What the thinking stores need of Durable Object SQLite storage, and the lazy schema migration they
// share. Node's SQLite stands in for the storage in tests, with the same engine as the runtime.
//
// Schema changes are an ordered list of migrations, applied when an object wakes, as in
// `AgentStore`. Never edit a shipped migration; add one at the end.

export type SqlValue = string | number | null;

/** The slice of Durable Object storage the stores use. */
export interface SqlStorage {
	readonly sql: {
		exec<T extends Record<string, SqlStorageValue>>(
			query: string,
			...bindings: SqlValue[]
		): {
			toArray(): T[];
			/** Rows the statement wrote, indexes included: what Durable Object SQLite bills. */
			readonly rowsWritten?: number;
		};
		/** The database's size in bytes: what Durable Object storage bills. */
		readonly databaseSize?: number;
	};
	transactionSync<T>(closure: () => T): T;
}

/** What one ledger call wrote, and how big the ledger is after it (agents stage 6 meters). */
export interface StoreMeter {
	readonly rowsWritten: number;
	readonly databaseSize: number;
}

/**
 * Storage that counts the rows its statements write, for the meters. Each statement's rows are read
 * at once, so its `rowsWritten` is final when it is counted; every store reads its results with
 * `toArray()` anyway. `measure` runs a closure and answers what it wrote.
 */
export function countingWrites(storage: SqlStorage): {
	readonly storage: SqlStorage;
	measure<T>(closure: () => T): { result: T; meter: StoreMeter };
} {
	let written = 0;
	const sql: SqlStorage['sql'] = {
		exec<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: SqlValue[]) {
			const cursor = storage.sql.exec<T>(query, ...bindings);
			const rows = cursor.toArray();
			const rowsWritten = cursor.rowsWritten ?? 0;
			written += rowsWritten;
			return { toArray: () => rows, rowsWritten };
		},
		get databaseSize() {
			return storage.sql.databaseSize;
		}
	};
	return {
		storage: { sql, transactionSync: (closure) => storage.transactionSync(closure) },
		measure(closure) {
			const before = written;
			const result = closure();
			return {
				result,
				meter: { rowsWritten: written - before, databaseSize: storage.sql.databaseSize ?? 0 }
			};
		}
	};
}

/** Brings the schema up to date. Safe to run on every construction. */
export function migrate(storage: SqlStorage, migrations: readonly (readonly string[])[]): void {
	const sql = storage.sql;
	sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)');
	const current =
		sql.exec<{ value: number }>(`SELECT value FROM meta WHERE key = 'schema_version'`).toArray()[0]
			?.value ?? 0;

	for (let version = current + 1; version <= migrations.length; version++) {
		storage.transactionSync(() => {
			for (const statement of migrations[version - 1]) sql.exec(statement);
			sql.exec(
				`INSERT INTO meta (key, value) VALUES ('schema_version', ?)
				 ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
				version
			);
		});
	}
}

export const dayMs = 86_400_000;
