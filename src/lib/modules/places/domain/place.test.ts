import { describe, expect, it } from 'vitest';

import { InvalidPlaceError } from './errors';
import {
	canPost,
	canRead,
	labelFrom,
	pageLimit,
	parsePlaceRequest,
	placeAddressOf,
	placeRefOf,
	placeRules,
	type Viewer
} from './place';

const placeId = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';

function request(overrides: Record<string, string> = {}) {
	return { slug: 'garden-club', title: 'Garden club', ...overrides };
}

describe('asking for a place', () => {
	it('accepts a slug and a title, trimmed, as an organisation place with no description', () => {
		expect(parsePlaceRequest(request({ slug: ' garden-club ', title: ' Garden club ' }))).toEqual({
			slug: 'garden-club',
			title: 'Garden club',
			description: '',
			visibility: 'organisation'
		});
	});

	it('keeps a description and a public visibility', () => {
		expect(
			parsePlaceRequest(request({ description: ' Seeds and soil ', visibility: 'public' }))
		).toMatchObject({ description: 'Seeds and soil', visibility: 'public' });
	});

	it('gives every place the address place:<id>', () => {
		expect(placeAddressOf(placeId)).toBe(`place:${placeId}`);
	});

	it('makes the label optional: absent or blank is no label', () => {
		expect(parsePlaceRequest({ title: 'Notes' }).slug).toBeNull();
		expect(parsePlaceRequest(request({ slug: '   ' })).slug).toBeNull();
	});

	it('refuses a label shaped like a place id, so a path segment is never both', () => {
		expect(() => parsePlaceRequest(request({ slug: placeId }))).toThrow(/place id/);
	});

	it.each([
		'Garden',
		'garden!',
		'garden club',
		'-garden',
		'garden-',
		'gar--den',
		'1garden',
		'ab',
		'a'.repeat(placeRules.slugMax + 1)
	])('refuses the malformed slug %j', (slug) => {
		expect(() => parsePlaceRequest(request({ slug }))).toThrow(InvalidPlaceError);
	});

	it.each(['abc', 'garden-club-2', 'a1b2', 'a'.repeat(placeRules.slugMax)])(
		'accepts the slug %j',
		(slug) => {
			expect(parsePlaceRequest(request({ slug })).slug).toBe(slug);
		}
	);

	it('refuses a reserved slug, because platform addresses must never be claimable', () => {
		expect(() => parsePlaceRequest(request({ slug: 'genesis' }))).toThrow(/reserved/);
		expect(() => parsePlaceRequest(request({ slug: 'api' }))).toThrow(InvalidPlaceError);
	});

	it('refuses a place without a title', () => {
		expect(() => parsePlaceRequest(request({ title: '  ' }))).toThrow(/needs a title/);
	});

	it('refuses a title or description past the limit', () => {
		expect(() =>
			parsePlaceRequest(request({ title: 'x'.repeat(placeRules.titleMax + 1) }))
		).toThrow(InvalidPlaceError);
		expect(() =>
			parsePlaceRequest(request({ description: 'x'.repeat(placeRules.descriptionMax + 1) }))
		).toThrow(InvalidPlaceError);
	});

	it('refuses an unknown visibility', () => {
		expect(() => parsePlaceRequest(request({ visibility: 'secret' }))).toThrow(/Visibility/);
	});
});

describe('who may read and post', () => {
	const organisationPlace = { visibility: 'organisation', organizationId: 'org-a' } as const;
	const publicPlace = { visibility: 'public', organizationId: 'org-a' } as const;
	const member: Viewer = { organizationId: 'org-a', actor: 'user:member' };
	const agent: Viewer = { organizationId: 'org-a', actor: 'agent:scout' };
	const outsider: Viewer = { organizationId: 'org-b', actor: 'user:outsider' };
	const signedOut: Viewer = { organizationId: null, actor: null };

	it('lets members read and post in their organisation place, as themselves or an agent', () => {
		expect(canRead(organisationPlace, member)).toBe(true);
		expect(canPost(organisationPlace, member)).toBe(true);
		expect(canPost(organisationPlace, agent)).toBe(true);
	});

	it('hides an organisation place from outsiders and the signed out', () => {
		expect(canRead(organisationPlace, outsider)).toBe(false);
		expect(canRead(organisationPlace, signedOut)).toBe(false);
		expect(canPost(organisationPlace, outsider)).toBe(false);
	});

	it('lets anyone read a public place and anyone signed in post in it', () => {
		expect(canRead(publicPlace, signedOut)).toBe(true);
		expect(canRead(publicPlace, outsider)).toBe(true);
		expect(canPost(publicPlace, outsider)).toBe(true);
		expect(canPost(publicPlace, signedOut)).toBe(false);
	});

	it('never lets a viewer without an actor post, even in their own organisation', () => {
		expect(canPost(organisationPlace, { organizationId: 'org-a', actor: null })).toBe(false);
	});
});

describe('page size', () => {
	it.each([
		[undefined, placeRules.pageDefault],
		[null, placeRules.pageDefault],
		[0, placeRules.pageDefault],
		[-5, placeRules.pageDefault],
		[Number.NaN, placeRules.pageDefault],
		[Number.POSITIVE_INFINITY, placeRules.pageDefault],
		[10, 10],
		[10.7, 10],
		[placeRules.pageMax + 1, placeRules.pageMax]
	])('turns a requested %s into %s', (requested, expected) => {
		expect(pageLimit(requested)).toBe(expected);
	});
});

describe('what a reference names', () => {
	it('reads a bare id and a place address as the id', () => {
		expect(placeRefOf(placeId)).toEqual({ placeId });
		expect(placeRefOf(`place:${placeId}`)).toEqual({ placeId });
	});

	it('reads anything shaped like a label as a label', () => {
		expect(placeRefOf('allotment-swap')).toEqual({ slug: 'allotment-swap' });
	});

	it.each(['', '../garden', 'Garden', 'place:garden', 'place:'])('names nothing for %j', (ref) => {
		expect(placeRefOf(ref)).toBeNull();
	});
});

describe('the label a title suggests', () => {
	it.each([
		['Allotment Swap', 'allotment-swap'],
		['  Seed   Library! ', 'seed-library'],
		['Café Crème', 'cafe-creme'],
		['2026 Plans', 'plans'],
		['A'.repeat(30) + ' ' + 'b'.repeat(30), 'a'.repeat(30) + '-' + 'b'.repeat(17)]
	])('labels %j as %j', (title, label) => {
		expect(labelFrom(title)).toBe(label);
	});

	it.each(['!!', '12', 'ab', 'Admin'])('suggests no label for %j', (title) => {
		expect(labelFrom(title)).toBeNull();
	});

	it('never suggests a label that ends in a hyphen after the cut', () => {
		const label = labelFrom('a'.repeat(47) + ' tail');
		expect(label).toBe('a'.repeat(47));
	});
});
