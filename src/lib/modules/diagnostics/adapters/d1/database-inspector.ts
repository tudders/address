// db-policy: allow-count — this adapter's subject *is* row counts. The diagnostics page reports how
// many rows each table holds, so there is no list it could count in memory instead. Every count here
// is deliberate, batched into one round trip, and confined to a page an operator opens by hand.

import { isApplicationTable } from '../../domain/database-table';
import type { DatabaseColumn } from '../../domain/database-table';
import type { DatabaseInspector } from '../../ports/database-inspector';

type MasterRow = { name: string; type: string };
type ColumnRow = { name: string; type: string | null; pk: number; notnull: number };

/** Doubles embedded quotes so a table name can be interpolated where a bind parameter is illegal. */
function quoteIdentifier(name: string): string {
	return `"${name.replaceAll('"', '""')}"`;
}

export function createDatabaseInspector(d1: D1Database): DatabaseInspector {
	return {
		async listTables() {
			const listed = await d1
				.prepare(
					`SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') ORDER BY type, name`
				)
				.all<MasterRow>();

			const rows = listed.results.filter((row) => isApplicationTable(row.name));

			// Two round trips for the whole database rather than two per table: a schema of twenty
			// tables is sixty statements otherwise, and this page is read on a database someone is
			// already worried about.
			const [columns, counts] = await Promise.all([readColumns(d1, rows), countRows(d1, rows)]);

			return rows.map((row) => ({
				name: row.name,
				kind: row.type === 'view' ? 'view' : 'table',
				rowCount: counts[row.name] ?? null,
				columns: columns[row.name] ?? []
			}));
		}
	};
}

// A table name cannot be bound as a parameter, and PRAGMA takes no bind parameters at all. The
// values are not user input -- they came from sqlite_master a moment ago -- and are quoted anyway.
async function readColumns(
	d1: D1Database,
	rows: readonly MasterRow[]
): Promise<Record<string, readonly DatabaseColumn[]>> {
	if (rows.length === 0) return {};
	const statements = rows.map((row) =>
		d1.prepare(`PRAGMA table_info(${quoteIdentifier(row.name)})`)
	);

	const results = await d1.batch<ColumnRow>(statements);
	const columns: Record<string, readonly DatabaseColumn[]> = {};
	results.forEach((result, index) => {
		columns[rows[index].name] = result.results.map((column) => ({
			name: column.name,
			type: column.type ?? '',
			primaryKey: column.pk > 0,
			notNull: column.notnull === 1
		}));
	});
	return columns;
}

/**
 * One batch for every count, falling back to counting individually if the batch is rejected. A batch
 * is a transaction: a view whose underlying table was dropped still appears in sqlite_master but
 * cannot be read, and one such failure would otherwise take every other count with it.
 */
async function countRows(
	d1: D1Database,
	rows: readonly MasterRow[]
): Promise<Record<string, number | null>> {
	if (rows.length === 0) return {};
	const counts: Record<string, number | null> = {};

	try {
		const results = await d1.batch<{ total: number }>(
			rows.map((row) => d1.prepare(`SELECT count(*) AS total FROM ${quoteIdentifier(row.name)}`))
		);
		results.forEach((result, index) => {
			counts[rows[index].name] = result.results[0]?.total ?? null;
		});
		return counts;
	} catch {
		await Promise.all(
			rows.map(async (row) => {
				counts[row.name] = await countOne(d1, row.name);
			})
		);
		return counts;
	}
}

async function countOne(d1: D1Database, table: string): Promise<number | null> {
	try {
		const counted = await d1
			.prepare(`SELECT count(*) AS total FROM ${quoteIdentifier(table)}`)
			.first<{ total: number }>();
		return counted?.total ?? null;
	} catch {
		return null;
	}
}
