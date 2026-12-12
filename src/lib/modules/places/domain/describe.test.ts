import { describe, expect, it } from 'vitest';

import { createValidator } from '$lib/shared/validation';

import { describePlace, placeInputs } from './describe';
import { placeRules, type PlaceProfile } from './place';

const gardenId = '5d0c7c1e-8f43-4b8e-9f5a-0d7b6f1e2a33';

function profile(overrides: Partial<PlaceProfile> = {}): PlaceProfile {
	return {
		placeId: gardenId,
		slug: 'garden-club',
		address: `place:${gardenId}`,
		type: 'genesis.collection',
		title: 'Garden club',
		description: 'Seeds, soil, and swaps.',
		visibility: 'public',
		version: 3,
		createdBy: 'user:owner',
		createdAt: new Date('2026-12-01T09:00:00Z'),
		threadCount: 2,
		postCount: 5,
		lastPostAt: new Date('2026-12-08T10:00:00Z'),
		...overrides
	};
}

const origin = 'https://address.example';

describe('a place describing itself', () => {
	it('says what it is, with live counts', () => {
		expect(describePlace(profile(), origin)).toMatchObject({
			address: `place:${gardenId}`,
			placeId: gardenId,
			slug: 'garden-club',
			type: 'genesis.collection',
			title: 'Garden club',
			description: 'Seeds, soil, and swaps.',
			visibility: 'public',
			counts: { threads: 2, posts: 5 },
			lastPostAt: '2026-12-08T10:00:00.000Z'
		});
	});

	it('has no last post until someone posts', () => {
		expect(describePlace(profile({ lastPostAt: null }), origin).lastPostAt).toBeNull();
	});

	it('lists every operation at an absolute href under its permanent id', () => {
		const operations = describePlace(profile(), `${origin}/`).operations.map(
			({ verb, method, href }) => `${verb} ${method} ${href}`
		);

		expect(operations).toEqual([
			`describe GET https://address.example/api/places/${gardenId}`,
			`read GET https://address.example/api/places/${gardenId}/threads?cursor={cursor}`,
			`create POST https://address.example/api/places/${gardenId}/threads`,
			`read GET https://address.example/api/places/${gardenId}/threads/{threadId}?cursor={cursor}`,
			`post POST https://address.example/api/places/${gardenId}/threads/{threadId}/posts`,
			`read GET https://address.example/api/places/${gardenId}/receipts`
		]);
	});

	it('uses only the documented placeholders', () => {
		for (const { href } of describePlace(profile(), origin).operations) {
			const placeholders = href.match(/\{[^}]+\}/g) ?? [];
			for (const placeholder of placeholders)
				expect(['{cursor}', '{threadId}']).toContain(placeholder);
		}
	});

	it('needs no identity to read a public place, but always to post', () => {
		const operations = describePlace(profile(), origin).operations;

		expect(operations.filter((op) => op.method === 'GET').every((op) => !op.requiresIdentity)).toBe(
			true
		);
		expect(operations.filter((op) => op.method === 'POST').every((op) => op.requiresIdentity)).toBe(
			true
		);
	});

	it('needs identity for everything in an organisation place', () => {
		const operations = describePlace(profile({ visibility: 'organisation' }), origin).operations;

		expect(operations.every((op) => op.requiresIdentity)).toBe(true);
	});

	it('gives every POST its request body as JSON Schema, and no GET one', () => {
		for (const op of describePlace(profile(), origin).operations) {
			expect(op.input !== undefined).toBe(op.method === 'POST');
		}
	});
});

describe('the advertised request bodies', () => {
	const startThread = createValidator(placeInputs.startThread);
	const reply = createValidator(placeInputs.reply);

	it('accept what the place accepts', () => {
		expect(startThread.parse({ title: 'Blight', body: 'Help!' }).ok).toBe(true);
		expect(startThread.parse({ title: 'Blight', body: 'Help!', as: 'scout' }).ok).toBe(true);
		expect(reply.parse({ body: 'Agreed' }).ok).toBe(true);
		expect(reply.parse({ body: 'Agreed', replyTo: 'post-1', as: 'scout' }).ok).toBe(true);
	});

	it("refuse what the domain would, at the domain's own limits", () => {
		expect(startThread.parse({ body: 'Help!' }).ok).toBe(false);
		expect(startThread.parse({ title: '', body: 'Help!' }).ok).toBe(false);
		expect(
			startThread.parse({ title: 'x'.repeat(placeRules.threadTitleMax + 1), body: 'Help!' }).ok
		).toBe(false);
		expect(reply.parse({ body: 'x'.repeat(placeRules.bodyMax + 1) }).ok).toBe(false);
		expect(reply.parse({ body: 'x'.repeat(placeRules.bodyMax) }).ok).toBe(true);
		expect(reply.parse({ body: 'Agreed', author: 'agent:someone' }).ok).toBe(false);
	});
});
