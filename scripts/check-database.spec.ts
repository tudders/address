import { describe, expect, it } from 'vitest';

import { inspectDatabaseSource } from './check-database';

describe('database policy checker', () => {
	it('rejects D1 query promises grouped with Promise.all', () => {
		const source = `
import { getDb } from '$lib/platform/database/client';

export function createRepository(d1: D1Database) {
	const db = getDb(d1, schema);

	return Promise.all([
		db.select().from(schema.account).all(),
		db.select().from(schema.invoice).all()
	]);
}
`;

		expect(inspectDatabaseSource(source, 'src/lib/modules/test/adapters/d1/repository.ts')).toEqual(
			[
				expect.objectContaining({
					code: 'DB001',
					line: 7,
					queryCount: 2
				})
			]
		);
	});

	it('allows a D1 batch because it uses one database round trip', () => {
		const source = `
import { getDb } from '$lib/platform/database/client';

export function createRepository(d1: D1Database) {
	const db = getDb(d1, schema);

	return db.batch([
		db.select().from(schema.account),
		db.select().from(schema.invoice)
	]);
}
`;

		expect(inspectDatabaseSource(source, 'src/lib/modules/test/adapters/d1/repository.ts')).toEqual(
			[]
		);
	});

	it('rejects a row count, because D1 bills rows scanned', () => {
		const source = `
import { count } from 'drizzle-orm';
import { getDb } from '$lib/platform/database/client';

export function createRepository(d1: D1Database) {
	const db = getDb(d1, schema);

	return db.select({ total: count() }).from(schema.member);
}
`;

		expect(inspectDatabaseSource(source, 'src/lib/modules/test/adapters/d1/repository.ts')).toEqual(
			[expect.objectContaining({ code: 'DB002', line: 8 })]
		);
	});

	it('rejects the same count written as raw SQL', () => {
		const source = `
export function createRepository(d1: D1Database) {
	const db = getDb(d1, schema);

	return db.run(sql\`select count(*) from base_auth_member\`);
}
`;

		expect(inspectDatabaseSource(source, 'src/lib/modules/test/adapters/d1/repository.ts')).toEqual(
			[expect.objectContaining({ code: 'DB002', line: 5 })]
		);
	});

	it('allows a count in a file that says why it has to count', () => {
		const source = `
// db-policy: allow-count — this adapter reports row counts; there is no list to count in memory.
export function createRepository(d1: D1Database) {
	return d1.prepare('select count(*) as total from base_auth_member').first();
}
`;

		expect(inspectDatabaseSource(source, 'src/lib/modules/test/adapters/d1/repository.ts')).toEqual(
			[]
		);
	});

	it('does not accept an opt-out with no reason behind it', () => {
		const source = `
// db-policy: allow-count
export function createRepository(d1: D1Database) {
	return d1.prepare('select count(*) as total from base_auth_member').first();
}
`;

		expect(inspectDatabaseSource(source, 'src/lib/modules/test/adapters/d1/repository.ts')).toEqual(
			[expect.objectContaining({ code: 'DB002' })]
		);
	});

	it('leaves a list read alone — counting it is the caller’s job, in memory', () => {
		const source = `
import { getDb } from '$lib/platform/database/client';

export function createRepository(d1: D1Database) {
	const db = getDb(d1, schema);

	return db.select().from(schema.member).where(eq(schema.member.organizationId, id));
}
`;

		expect(inspectDatabaseSource(source, 'src/lib/modules/test/adapters/d1/repository.ts')).toEqual(
			[]
		);
	});

	it('does not mistake unrelated concurrent work for database queries', () => {
		const source = `
export function inspectStorage() {
	return Promise.all([readObjectStore(), readKeyValueStore()]);
}
`;

		expect(inspectDatabaseSource(source, 'src/lib/modules/test/adapters/d1/repository.ts')).toEqual(
			[]
		);
	});
});
