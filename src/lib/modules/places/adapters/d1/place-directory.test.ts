import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';

import type { PlaceListing } from '../../domain/place';
import { createPlaceDirectory } from './place-directory';

// The D1 directory against the real migrations, on Node's SQLite: the database is built from
// `drizzle/` up to 0012 (stage 5), holds a place written then, and is migrated to the current
// schema. That proves migration 0013 on a database that has data, which E2E (starting empty)
// cannot. Drizzle drives D1 through `prepare(...).bind(...)` and `all`, `raw`, and `run`; the
// shim below answers those from SQLite.

const migrationsDir = path.resolve(__dirname, '../../../../../../drizzle');

function migrations(): { tag: string; statements: string[] }[] {
	return readdirSync(migrationsDir)
		.filter((file) => /^\d{4}_.*\.sql$/.test(file))
		.sort()
		.map((file) => ({
			tag: file.slice(0, 4),
			statements: readFileSync(path.join(migrationsDir, file), 'utf8')
				.split('--> statement-breakpoint')
				.map((statement) => statement.trim())
				.filter(Boolean)
		}));
}

function migrate(db: DatabaseSync, from: number, through: number) {
	for (const migration of migrations()) {
		const number = Number(migration.tag);
		if (number < from || number > through) continue;
		for (const statement of migration.statements) db.exec(statement);
	}
}

function d1(db: DatabaseSync): D1Database {
	const prepare = (query: string, params: SQLInputValue[] = []) => {
		const statement = {
			bind: (...values: SQLInputValue[]) => prepare(query, values),
			all: async () => ({ results: db.prepare(query).all(...params), success: true }),
			raw: async () =>
				db
					.prepare(query)
					.all(...params)
					.map((row) => Object.values(row)),
			run: async () => {
				db.prepare(query).run(...params);
				return { success: true, results: [] };
			},
			first: async () => db.prepare(query).get(...params) ?? null
		};
		return statement;
	};
	return { prepare } as unknown as D1Database;
}

const legacyId = '6f1d2c3b-4a59-4e68-9d7c-8b9a0f1e2d3c';
const t0 = new Date('2026-12-01T10:00:00Z');

function listing(overrides: Partial<PlaceListing>): PlaceListing {
	const placeId = overrides.placeId ?? crypto.randomUUID();
	return {
		placeId,
		slug: 'general',
		address: `place:${placeId}`,
		title: 'General',
		description: '',
		visibility: 'organisation',
		organizationId: 'org-a',
		createdBy: 'user:owner',
		createdAt: t0,
		...overrides
	};
}

let db: DatabaseSync;
let directory: ReturnType<typeof createPlaceDirectory>;

beforeEach(() => {
	db = new DatabaseSync(':memory:');
	migrate(db, 0, 12);
	// Written as stage 5 wrote it: every place had a global slug.
	db.prepare(
		`INSERT INTO place_listing (id, organization_id, created_by, slug, title, description,
		 visibility, created_at, updated_at) VALUES (?, 'org-a', 'user:owner', 'allotment-swap',
		 'Allotment Swap', '', 'organisation', ?, ?)`
	).run(legacyId, t0.getTime(), t0.getTime());
	migrate(db, 13, 13);
	directory = createPlaceDirectory(d1(db));
});

describe('the directory after migration 0013', () => {
	it('keeps a place listed before it, found by its old slug and by its id', async () => {
		const bySlug = await directory.findBySlug('allotment-swap', 'org-a');
		const byId = await directory.findById(legacyId);

		expect(bySlug).toMatchObject({
			placeId: legacyId,
			slug: 'allotment-swap',
			address: `place:${legacyId}`,
			organizationId: 'org-a'
		});
		expect(byId).toEqual(bySlug);
	});

	it('scopes a label to its organisation', async () => {
		expect(await directory.claim(listing({ organizationId: 'org-a' }))).toBe('claimed');
		expect(await directory.claim(listing({ organizationId: 'org-b' }))).toBe('claimed');
		expect(await directory.claim(listing({ organizationId: 'org-a' }))).toBe('taken');
		expect(
			await directory.claim(listing({ slug: 'allotment-swap', organizationId: 'org-b' }))
		).toBe('claimed');
	});

	it('says a retried claim of the same place id exists, not taken', async () => {
		const first = listing({});
		await directory.claim(first);

		expect(await directory.claim(first)).toBe('exists');
		expect(await directory.claim({ ...first, slug: null })).toBe('exists');
	});

	it('never lets places without a label collide', async () => {
		expect(await directory.claim(listing({ slug: null }))).toBe('claimed');
		expect(await directory.claim(listing({ slug: null }))).toBe('claimed');
		expect(await directory.listForOrganisation('org-a')).toHaveLength(3);
	});

	it("finds the viewer's own place with a label first, else the oldest public one", async () => {
		const publicOld = listing({
			organizationId: 'org-p',
			visibility: 'public',
			createdAt: new Date(t0.getTime() + 1)
		});
		const publicNew = listing({
			organizationId: 'org-q',
			visibility: 'public',
			createdAt: new Date(t0.getTime() + 2)
		});
		const privateB = listing({ organizationId: 'org-b' });
		for (const entry of [publicNew, publicOld, privateB]) await directory.claim(entry);

		expect((await directory.findBySlug('general', 'org-b'))?.placeId).toBe(privateB.placeId);
		expect((await directory.findBySlug('general', 'org-c'))?.placeId).toBe(publicOld.placeId);
		expect((await directory.findBySlug('general', null))?.placeId).toBe(publicOld.placeId);
		// Another organisation's private place is never the answer.
		expect(await directory.findBySlug('allotment-swap', 'org-b')).toBeNull();
		expect(await directory.findBySlug('allotment-swap', null)).toBeNull();
	});

	it('drops the global slug index for the organisation-scoped one', () => {
		const indexes = db
			.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'place_listing'`)
			.all()
			.map((row) => row.name);

		expect(indexes).toContain('place_listing_slug_organization_id_idx');
		expect(indexes).not.toContain('place_listing_slug_idx');
	});
});
