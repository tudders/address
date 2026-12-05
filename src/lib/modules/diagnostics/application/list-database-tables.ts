import type { DatabaseTable } from '../domain/database-table';
import type { DiagnosticsDependencies } from './dependencies';

/**
 * Every table and view this environment's database actually holds. Unlike the storage probes, this
 * reads no owner-scoped data: it answers whether the migrations someone generated are the migrations
 * that ran here, which is the first question when a deployed feature fails on a missing table.
 */
export async function listDatabaseTables(
	deps: DiagnosticsDependencies
): Promise<readonly DatabaseTable[]> {
	return deps.database.listTables();
}
