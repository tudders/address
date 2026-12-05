// What a deployed database actually contains, as opposed to what the migration files say it should.
// The two diverge whenever a migration was generated but never applied to this environment, which is
// the failure this description exists to make visible.

export type DatabaseColumn = {
	readonly name: string;
	/** The declared SQLite type, e.g. `text`, `integer`. Empty for an untyped column. */
	readonly type: string;
	readonly primaryKey: boolean;
	readonly notNull: boolean;
};

export type DatabaseTable = {
	readonly name: string;
	readonly kind: 'table' | 'view';
	/** Null when the row count could not be read, which a view over a missing table can cause. */
	readonly rowCount: number | null;
	readonly columns: readonly DatabaseColumn[];
};

/**
 * SQLite's own bookkeeping and Cloudflare's internal tables are not part of the application schema,
 * so they are hidden. `d1_migrations` is kept: which migrations this database believes it has run is
 * exactly what someone reading this page needs to know.
 */
export function isApplicationTable(name: string): boolean {
	return !name.startsWith('sqlite_') && !name.startsWith('_cf_');
}
