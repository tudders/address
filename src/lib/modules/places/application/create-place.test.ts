import { describe, expect, it } from 'vitest';

import { createPlace } from './create-place';
import { InvalidPlaceError, PlaceUnavailableError, SlugTakenError } from '../domain/errors';
import type { PlaceListing } from '../domain/place';
import type { PlaceReceipt } from '../domain/receipt';
import type { PlaceDirectory } from '../ports/place-directory';
import type { PlaceHomes, PlaceOpening } from '../ports/place-homes';
import type { PlacesDependencies } from './dependencies';

const createdAt = new Date('2026-12-08T10:00:00Z');

function memoryDirectory(): PlaceDirectory & { listings: PlaceListing[] } {
	const listings: PlaceListing[] = [];
	return {
		listings,
		async claim(listing) {
			if (listings.some((existing) => existing.slug === listing.slug)) return 'taken';
			listings.push(listing);
			return 'claimed';
		},
		async release(placeId) {
			const index = listings.findIndex((listing) => listing.placeId === placeId);
			if (index >= 0) listings.splice(index, 1);
		},
		async findBySlug(slug) {
			return listings.find((listing) => listing.slug === slug) ?? null;
		},
		async listForOrganisation(organizationId) {
			return listings.filter((listing) => listing.organizationId === organizationId);
		},
		async listPublic() {
			return { items: listings.filter((listing) => listing.visibility === 'public'), next: null };
		}
	};
}

function memoryHomes(options: { fail?: boolean } = {}): PlaceHomes & { openings: PlaceOpening[] } {
	const openings: PlaceOpening[] = [];
	const unused = () => Promise.reject(new Error('not used by createPlace'));
	return {
		openings,
		async open(opening) {
			if (options.fail) throw new Error('object unreachable');
			openings.push(opening);
			return {
				id: 'receipt-1',
				actor: opening.actor,
				verb: 'create',
				target: `place:${opening.slug}`,
				targetVersion: 1,
				result: 'ok',
				contentHash: 'sha256:test',
				occurredAt: opening.at,
				causeId: null,
				rootCauseId: 'receipt-1',
				depth: 0,
				witness: 'platform',
				signature: null
			} satisfies PlaceReceipt;
		},
		profile: unused,
		threads: unused,
		thread: unused,
		startThread: unused,
		reply: unused,
		receipts: unused
	};
}

function world(options: { homes?: ReturnType<typeof memoryHomes> } = {}) {
	let next = 0;
	return {
		directory: memoryDirectory(),
		homes: options.homes ?? memoryHomes(),
		newId: () => `place-${++next}`,
		now: () => createdAt
	} satisfies PlacesDependencies;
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
	it('lists the place at its address and records its creation in its home', async () => {
		const deps = world();

		const result = await createPlace(deps, garden);

		expect(result.ok).toBe(true);
		if (!result.ok) return;
		expect(result.value.listing).toEqual({
			placeId: 'place-1',
			slug: 'garden-club',
			address: 'place:garden-club',
			title: 'Garden club',
			description: 'Seeds, soil, and swaps.',
			visibility: 'public',
			organizationId: 'org-a',
			createdBy: 'user:user-1',
			createdAt
		});
		expect(result.value.receipt).toMatchObject({ verb: 'create', target: 'place:garden-club' });
		expect(deps.homes.openings).toEqual([
			{
				placeId: 'place-1',
				slug: 'garden-club',
				title: 'Garden club',
				description: 'Seeds, soil, and swaps.',
				visibility: 'public',
				actor: 'user:user-1',
				at: createdAt
			}
		]);
	});

	it('records an agent as the creator when one acts', async () => {
		const result = await createPlace(world(), { ...garden, actor: 'agent:scout' });

		expect(result.ok && result.value.listing.createdBy).toBe('agent:scout');
	});

	it('defaults to an organisation-only place with no description', async () => {
		const result = await createPlace(world(), {
			organizationId: 'org-a',
			actor: 'user:user-1',
			slug: 'staff-room',
			title: 'Staff room'
		});

		expect(result.ok && result.value.listing).toMatchObject({
			visibility: 'organisation',
			description: ''
		});
	});

	it('refuses a taken slug, even from another organisation, and opens no home', async () => {
		const deps = world();
		await createPlace(deps, garden);

		const result = await createPlace(deps, {
			...garden,
			organizationId: 'org-b',
			actor: 'user:user-2'
		});

		expect(result).toEqual({ ok: false, error: expect.any(SlugTakenError) });
		expect(deps.directory.listings).toHaveLength(1);
		expect(deps.homes.openings).toHaveLength(1);
	});

	it('refuses a malformed request before touching the directory', async () => {
		const deps = world();

		const result = await createPlace(deps, { ...garden, slug: 'Garden Club!' });

		expect(result).toEqual({ ok: false, error: expect.any(InvalidPlaceError) });
		expect(deps.directory.listings).toHaveLength(0);
	});

	it('releases the slug when the home cannot be opened, so no listing points at nothing', async () => {
		const deps = world({ homes: memoryHomes({ fail: true }) });

		const result = await createPlace(deps, garden);

		expect(result).toEqual({ ok: false, error: expect.any(PlaceUnavailableError) });
		expect(await deps.directory.findBySlug('garden-club')).toBeNull();
	});
});
