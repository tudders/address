import { describe, expect, it } from 'vitest';

import { createPlace } from './create-place';
import {
	ActionConflictError,
	InvalidPlaceError,
	PlaceUnavailableError,
	SlugTakenError
} from '../domain/errors';
import type { PlaceListing, PlaceProfile } from '../domain/place';
import type { PlaceReceipt } from '../domain/receipt';
import type { PlaceDirectory } from '../ports/place-directory';
import type { PlaceHomes, PlaceOpening } from '../ports/place-homes';
import type { PlacesDependencies } from './dependencies';

const createdAt = new Date('2026-12-08T10:00:00Z');

/** As the D1 directory behaves: unique ids, and labels unique per organisation. */
function memoryDirectory(): PlaceDirectory & { listings: PlaceListing[] } {
	const listings: PlaceListing[] = [];
	return {
		listings,
		async claim(listing) {
			if (listings.some((existing) => existing.placeId === listing.placeId)) return 'exists';
			if (
				listing.slug !== null &&
				listings.some(
					(existing) =>
						existing.slug === listing.slug && existing.organizationId === listing.organizationId
				)
			)
				return 'taken';
			listings.push(listing);
			return 'claimed';
		},
		async release(placeId) {
			const index = listings.findIndex((listing) => listing.placeId === placeId);
			if (index >= 0) listings.splice(index, 1);
		},
		async findById(placeId) {
			return listings.find((listing) => listing.placeId === placeId) ?? null;
		},
		async findBySlug(slug, organizationId) {
			return (
				listings.find(
					(listing) => listing.slug === slug && listing.organizationId === organizationId
				) ??
				listings.find((listing) => listing.slug === slug && listing.visibility === 'public') ??
				null
			);
		},
		async listForOrganisation(organizationId) {
			return listings.filter((listing) => listing.organizationId === organizationId);
		},
		async listPublic() {
			return { items: listings.filter((listing) => listing.visibility === 'public'), next: null };
		}
	};
}

type HomeFailure = 'before_commit' | 'after_commit' | 'after_commit_and_reads';

/**
 * Homes keyed by place id, idempotent per id and per action as the real store is. `fail` throws on
 * the first open, either before anything is committed or after (a lost acknowledgement).
 */
function memoryHomes(options: { fail?: HomeFailure } = {}) {
	const opened = new Map<string, { opening: PlaceOpening; receipt: PlaceReceipt }>();
	const openings: PlaceOpening[] = [];
	let calls = 0;
	const unused = () => Promise.reject(new Error('not used by createPlace'));

	const homes: PlaceHomes = {
		async open(opening) {
			calls += 1;
			const fail = calls === 1 ? options.fail : undefined;
			if (fail === 'before_commit') throw new Error('object unreachable');
			const existing = opened.get(opening.placeId);
			if (existing) {
				if (opening.action && existing.opening.action?.inputHash !== opening.action.inputHash)
					return { ok: false, reason: 'conflict' };
				return { ok: true, receipt: existing.receipt };
			}
			const receipt: PlaceReceipt = {
				id: `receipt-${opening.placeId}`,
				actor: opening.actor,
				verb: 'create',
				target: `place:${opening.placeId}`,
				targetVersion: 1,
				result: 'ok',
				contentHash: 'sha256:test',
				occurredAt: opening.at,
				causeId: null,
				rootCauseId: `receipt-${opening.placeId}`,
				depth: 0,
				witness: 'platform',
				signature: null,
				actionId: opening.action?.id ?? null
			};
			opened.set(opening.placeId, { opening, receipt });
			openings.push(opening);
			if (fail) throw new Error('connection lost after commit');
			return { ok: true, receipt };
		},
		async profile(placeId) {
			if (options.fail === 'after_commit_and_reads' && calls === 1) throw new Error('unreachable');
			const home = opened.get(placeId);
			return home ? ({ placeId } as PlaceProfile) : null;
		},
		threads: unused,
		thread: unused,
		startThread: unused,
		reply: unused,
		receipts: unused
	};
	return { homes, openings };
}

function world(options: { fail?: HomeFailure } = {}) {
	let next = 0;
	const home = memoryHomes(options);
	const deps = {
		directory: memoryDirectory(),
		homes: home.homes,
		newId: () => `place-${++next}`,
		now: () => createdAt
	} satisfies PlacesDependencies;
	return { deps, openings: home.openings };
}

const garden = {
	organizationId: 'org-a',
	actor: 'user:user-1',
	slug: 'garden-club',
	title: 'Garden club',
	description: 'Seeds, soil, and swaps.',
	visibility: 'public'
} as const;

describe('creating a place', () => {
	it('lists the place at its id address and records its creation in its home', async () => {
		const { deps, openings } = world();

		const result = await createPlace(deps, garden);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.listing).toEqual({
			placeId: 'place-1',
			slug: 'garden-club',
			address: 'place:place-1',
			title: 'Garden club',
			description: 'Seeds, soil, and swaps.',
			visibility: 'public',
			organizationId: 'org-a',
			createdBy: 'user:user-1',
			createdAt
		});
		expect(result.value.reused).toBe(false);
		expect(result.value.receipt).toMatchObject({ verb: 'create', target: 'place:place-1' });
		expect(openings).toEqual([
			{
				placeId: 'place-1',
				slug: 'garden-club',
				title: 'Garden club',
				description: 'Seeds, soil, and swaps.',
				visibility: 'public',
				actor: 'user:user-1',
				at: createdAt,
				action: undefined
			}
		]);
	});

	it('records an agent as the creator when one acts', async () => {
		const result = await createPlace(world().deps, { ...garden, actor: 'agent:scout' });

		expect(result.ok && result.value.listing.createdBy).toBe('agent:scout');
	});

	it('defaults to an organisation-only place with no description and no label', async () => {
		const result = await createPlace(world().deps, {
			organizationId: 'org-a',
			actor: 'user:user-1',
			title: 'Staff room'
		});

		expect(result.ok && result.value.listing).toMatchObject({
			visibility: 'organisation',
			description: '',
			slug: null,
			address: 'place:place-1'
		});
	});

	it('lets places without a label share an organisation', async () => {
		const { deps } = world();
		const unlabelled = { organizationId: 'org-a', actor: 'user:user-1', title: 'Notes' } as const;

		expect((await createPlace(deps, unlabelled)).ok).toBe(true);
		expect((await createPlace(deps, { ...unlabelled, slug: '  ' })).ok).toBe(true);
		expect(deps.directory.listings).toHaveLength(2);
	});

	it('refuses a label the organisation already uses, and opens no home', async () => {
		const { deps, openings } = world();
		await createPlace(deps, garden);

		const result = await createPlace(deps, { ...garden, actor: 'user:user-2' });

		expect(result).toEqual({ ok: false, error: expect.any(SlugTakenError) });
		expect(deps.directory.listings).toHaveLength(1);
		expect(openings).toHaveLength(1);
	});

	it('lets another organisation use the same label', async () => {
		const { deps } = world();
		await createPlace(deps, garden);

		const result = await createPlace(deps, {
			...garden,
			organizationId: 'org-b',
			actor: 'user:user-2'
		});

		expect(result.ok && result.value.listing).toMatchObject({
			slug: 'garden-club',
			organizationId: 'org-b',
			placeId: 'place-2'
		});
	});

	it('refuses a malformed request before touching the directory', async () => {
		const { deps } = world();

		const result = await createPlace(deps, { ...garden, slug: 'Garden Club!' });

		expect(result).toEqual({ ok: false, error: expect.any(InvalidPlaceError) });
		expect(deps.directory.listings).toHaveLength(0);
	});

	it('releases the claim when the home never opened, so no listing points at nothing', async () => {
		const { deps } = world({ fail: 'before_commit' });

		const result = await createPlace(deps, garden);

		expect(result).toEqual({ ok: false, error: expect.any(PlaceUnavailableError) });
		expect(await deps.directory.findById('place-1')).toBeNull();
	});
});

describe('creating a place for an action', () => {
	const action = { id: 'action-a', inputHash: 'sha256:first' };
	const forum = {
		organizationId: 'org-a',
		actor: 'agent:scout',
		slug: 'allotment-swap',
		title: 'Allotment Swap',
		placeId: 'place-from-action',
		action
	} as const;

	it('keeps the place id the action allocated, and commits the action with the receipt', async () => {
		const { deps } = world();

		const result = await createPlace(deps, forum);

		expect(result.ok && result.value.listing.placeId).toBe('place-from-action');
		expect(result.ok && result.value.receipt?.actionId).toBe('action-a');
	});

	it('answers a retry with the first result: one listing, one home', async () => {
		const { deps, openings } = world();
		const first = await createPlace(deps, forum);

		const retried = await createPlace(deps, forum);

		expect(retried).toEqual(first);
		expect(deps.directory.listings).toHaveLength(1);
		expect(openings).toHaveLength(1);
	});

	it('is a conflict when the same action arrives with another input', async () => {
		const { deps } = world();
		await createPlace(deps, forum);

		const changed = await createPlace(deps, {
			...forum,
			action: { id: 'action-a', inputHash: 'sha256:changed' }
		});

		expect(changed).toEqual({ ok: false, error: expect.any(ActionConflictError) });
	});

	it('checks a home that failed after committing before releasing, and succeeds', async () => {
		const { deps, openings } = world({ fail: 'after_commit' });

		const result = await createPlace(deps, forum);

		expect(result.ok && result.value.receipt?.actionId).toBe('action-a');
		expect(deps.directory.listings).toHaveLength(1);
		expect(openings).toHaveLength(1);
	});

	it('releases the claim when the home cannot even be asked, and a retry still lands once', async () => {
		const { deps, openings } = world({ fail: 'after_commit_and_reads' });

		const first = await createPlace(deps, forum);
		expect(first).toEqual({ ok: false, error: expect.any(PlaceUnavailableError) });

		const retried = await createPlace(deps, forum);
		expect(retried.ok && retried.value.listing.placeId).toBe('place-from-action');
		expect(openings).toHaveLength(1);
	});

	it('reuses the organisation’s place with the label when asked to, writing nothing', async () => {
		const { deps, openings } = world();
		const existing = await createPlace(deps, { ...forum, actor: 'agent:scout' });
		if (!existing.ok) throw existing.error;

		const result = await createPlace(deps, {
			...forum,
			actor: 'agent:ranger',
			placeId: 'place-from-second-action',
			action: { id: 'action-b', inputHash: 'sha256:other' },
			ifLabelTaken: 'reuse'
		});

		expect(result).toEqual({
			ok: true,
			value: { listing: existing.value.listing, receipt: null, reused: true }
		});
		expect(deps.directory.listings).toHaveLength(1);
		expect(openings).toHaveLength(1);
	});

	it('never reuses another organisation’s public place with the label', async () => {
		const { deps } = world();
		await createPlace(deps, { ...forum, organizationId: 'org-b', visibility: 'public' });

		const result = await createPlace(deps, {
			...forum,
			placeId: 'place-in-a',
			ifLabelTaken: 'reuse'
		});

		expect(result.ok && result.value).toMatchObject({
			reused: false,
			listing: { placeId: 'place-in-a', organizationId: 'org-a' }
		});
	});

	it('refuses a place id another organisation already holds', async () => {
		const { deps } = world();
		await createPlace(deps, forum);

		const result = await createPlace(deps, { ...forum, organizationId: 'org-b' });

		expect(result).toEqual({ ok: false, error: expect.any(PlaceUnavailableError) });
	});
});
