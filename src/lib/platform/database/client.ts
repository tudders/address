import { drizzle } from 'drizzle-orm/d1';
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import type { SQLiteTransaction } from 'drizzle-orm/sqlite-core';

/**
 * Accepts a session as readily as a raw binding, because under read replication `env.DB` is a
 * `D1DatabaseSession` substituted per request in `hooks.server.ts` (see `./session.ts`). Adapters
 * pass whatever they were handed and never learn which they have.
 *
 * The cast is sound: drizzle drives D1 through `prepare` and `batch`, and a session provides both.
 */
export const getDb = <TSchema extends Record<string, unknown>>(
	d1: D1Database | D1DatabaseSession,
	schema: TSchema
) => drizzle(d1 as D1Database, { schema });

export type D1Transaction<TSchema extends Record<string, unknown>> = SQLiteTransaction<
	'sync',
	unknown,
	TSchema,
	ExtractTablesWithRelations<TSchema>
>;
