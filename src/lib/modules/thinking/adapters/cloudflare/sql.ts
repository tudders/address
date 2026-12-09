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
		): { toArray(): T[] };
	};
	transactionSync<T>(closure: () => T): T;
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
