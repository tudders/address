// Places: create a forum, start a thread, reply to a post, and find the trail on the place. Each
// place lives at its permanent id; its label is optional and unique only within an organisation.
// See docs/project/behaviour/places/forum.md for the promises these journeys prove.

import { expect, test, type Page } from '@playwright/test';

/** `DEV_OTP` fixes the code in the e2e environment (see `preview:e2e`). */
const OTP = '111111';

function unique(prefix: string): string {
	return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

async function signInFresh(page: Page): Promise<void> {
	await page.goto('/login');
	await page.getByLabel('Email address').fill(`${unique('owner')}@example.com`);
	await page.getByRole('button', { name: 'Send one-time code' }).click();
	await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
	await page.getByLabel('One-time code').fill(OTP);
	await page.getByRole('button', { name: 'Verify and continue' }).click();
	await expect(page).toHaveURL(/\/app$/);
}

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

async function createPlace(page: Page, slug: string, title = 'Gardening'): Promise<void> {
	await page.getByLabel('Label (optional)').fill(slug);
	await page.getByLabel('Title').fill(title);
	await page.getByLabel('Description').fill('Where we compare notes on soil');
	await page.getByRole('button', { name: 'Create place' }).click();
}

/** The place id from a place page's URL. */
function placeIdOf(page: Page): string {
	const id = new URL(page.url()).pathname.split('/')[3];
	expect(id).toMatch(new RegExp(`^${uuid}$`));
	return id;
}

test('a member creates a place, starts a thread, replies, and finds the receipts', async ({
	page
}) => {
	const slug = unique('garden');
	await signInFresh(page);

	await page.getByRole('link', { name: 'Places', exact: true }).click();
	await expect(page).toHaveURL(/\/app\/places$/);
	await expect(page.getByText('No places yet.')).toBeVisible();

	await page.evaluate(() => {
		(window as unknown as { __alive?: boolean }).__alive = true;
	});

	await createPlace(page, slug);
	await expect(page).toHaveURL(new RegExp(`/app/places/${uuid}$`));
	const placeId = placeIdOf(page);
	await expect(page.getByTestId('place-address')).toHaveText(`place:${placeId}`);
	await expect(page.getByTestId('place-label')).toHaveText(slug);
	await expect(page.getByText('No threads yet.')).toBeVisible();

	await page.getByLabel('Title').fill('Clay soil');
	await page.getByLabel('Body').fill('What works in heavy clay?\nAsking for a raised bed.');
	await page.getByRole('button', { name: 'Start thread' }).click();
	await expect(page).toHaveURL(new RegExp(`/app/places/${placeId}/[^/?#]+$`));
	await expect(page.getByRole('heading', { name: 'Clay soil' })).toBeVisible();

	const posts = page.getByTestId('post');
	await expect(posts).toHaveCount(1);
	await expect(posts.first().getByTestId('post-body')).toHaveText(
		'What works in heavy clay?\nAsking for a raised bed.'
	);

	await posts.first().getByRole('button', { name: 'Reply', exact: true }).click();
	await expect(page.getByTestId('replying-to')).toBeVisible();
	await page.getByLabel('Message').fill('Compost, and lots of it.');
	await page.getByRole('button', { name: 'Post reply' }).click();

	await expect(posts).toHaveCount(2);
	await expect(posts.nth(1).getByTestId('post-body')).toHaveText('Compost, and lots of it.');
	await expect(posts.nth(1).getByTestId('post-reply-to')).toContainText('in reply to #');
	await expect(page.getByTestId('replying-to')).toBeHidden();
	await expect(page).toHaveURL(/#post-/);
	const replyId = new URL(page.url()).hash.slice('#post-'.length);
	expect(await page.evaluate(() => (window as unknown as { __alive?: boolean }).__alive)).toBe(
		true
	);

	await page.getByRole('link', { name: 'Gardening', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`/app/places/${placeId}$`));
	await expect(page.getByTestId('threads').getByRole('link', { name: 'Clay soil' })).toBeVisible();
	await expect(page.getByTestId('place-counts')).toContainText('1 thread · 2 posts');

	await page.locator('summary', { hasText: 'Receipts' }).click();
	const receipts = page.getByTestId('receipt');
	const targeting = (target: string) =>
		receipts.filter({
			has: page.getByTestId('receipt-target').filter({ hasText: new RegExp(`^${target}$`) })
		});
	await expect(targeting(`place:${placeId}`)).toHaveCount(1);
	await expect(targeting(`place:${placeId}`).getByTestId('receipt-verb')).toHaveText('create');
	await expect(targeting(`place:${placeId}/post/${replyId}`)).toHaveCount(1);
	await expect(
		targeting(`place:${placeId}/post/${replyId}`).getByTestId('receipt-verb')
	).toHaveText('post');

	// The API answers under the id, and its self-description points there too.
	const described = await page.request.get(`/api/places/${placeId}`);
	expect(described.status()).toBe(200);
	expect(await described.json()).toMatchObject({
		address: `place:${placeId}`,
		placeId,
		slug,
		operations: expect.arrayContaining([
			expect.objectContaining({ href: expect.stringContaining(`/api/places/${placeId}/threads`) })
		])
	});
});

test('a label is per organisation, and old label links still open the place', async ({
	browser
}) => {
	const slug = unique('general');

	const ownerA = await browser.newPage();
	await signInFresh(ownerA);
	await ownerA.goto('/app/places');
	await createPlace(ownerA, slug);
	await expect(ownerA).toHaveURL(new RegExp(`/app/places/${uuid}$`));
	const placeA = placeIdOf(ownerA);

	// The same organisation cannot use the label twice.
	await ownerA.goto('/app/places');
	await createPlace(ownerA, slug, 'Second');
	await expect(ownerA.getByRole('alert')).toContainText('is taken');
	await expect(ownerA).toHaveURL(/\/app\/places$/);

	// Another organisation can, and gets its own place.
	const ownerB = await (await browser.newContext()).newPage();
	await signInFresh(ownerB);
	await ownerB.goto('/app/places');
	await createPlace(ownerB, slug, 'Ours too');
	await expect(ownerB).toHaveURL(new RegExp(`/app/places/${uuid}$`));
	const placeB = placeIdOf(ownerB);
	expect(placeB).not.toBe(placeA);

	// A label link redirects to the viewer's own organisation's place at its id URL.
	await ownerA.goto(`/app/places/${slug}`);
	await expect(ownerA).toHaveURL(new RegExp(`/app/places/${placeA}$`));
	await ownerB.goto(`/app/places/${slug}`);
	await expect(ownerB).toHaveURL(new RegExp(`/app/places/${placeB}$`));
	await expect(ownerB.getByRole('heading', { name: 'Ours too' })).toBeVisible();
	const byLabel = await ownerA.request.get(`/api/places/${slug}`);
	expect(byLabel.status()).toBe(200);
	expect((await byLabel.json()).placeId).toBe(placeA);

	// An organisation place is invisible to another organisation and to the signed out: the same
	// answer as a place that does not exist, by id, by API, and by its receipts.
	expect((await ownerB.goto(`/app/places/${placeA}`))?.status()).toBe(404);
	const signedOut = await (await browser.newContext()).newPage();
	const never = crypto.randomUUID();
	for (const path of [`/api/places/${placeA}`, `/api/places/${placeA}/receipts`]) {
		for (const reader of [ownerB, signedOut]) {
			const response = await reader.request.get(path);
			expect(response.status()).toBe(404);
			expect(await response.json()).toEqual(
				await (await reader.request.get(path.replace(placeA, never))).json()
			);
		}
	}
});

test('a place with no label opens at its id', async ({ page }) => {
	await signInFresh(page);
	await page.goto('/app/places');
	await page.getByLabel('Title').fill('Notes');
	await page.getByRole('button', { name: 'Create place' }).click();

	await expect(page).toHaveURL(new RegExp(`/app/places/${uuid}$`));
	const placeId = placeIdOf(page);
	await expect(page.getByRole('heading', { name: 'Notes' })).toBeVisible();
	await expect(page.getByTestId('place-label')).toHaveCount(0);
	expect((await page.request.get(`/api/places/${placeId}`)).status()).toBe(200);
});

test('a form cannot name the owner: extra fields are refused, never applied', async ({ page }) => {
	await signInFresh(page);
	const origin = new URL(page.url()).origin;

	// A hand-built submission, as an attacker would send it: the visible fields plus the owner. The
	// `x-sveltekit-action` header asks for the action's own result, as `enhance` does; without it a
	// refused form re-renders the page with a 200.
	async function submit(action: string, form: Record<string, string>) {
		const response = await page.request.post(action, {
			headers: { origin, 'x-sveltekit-action': 'true', accept: 'application/json' },
			form
		});
		return (await response.json()) as { type: string; status: number };
	}

	const slug = unique('smuggled');
	expect(
		await submit('/app/places?/create', { slug, title: 'Smuggled', organizationId: 'other-org' })
	).toMatchObject({ type: 'failure', status: 400 });
	// Asked as the signed-in owner, who could see it if it had been created in their organisation.
	expect((await page.request.get(`/api/places/${slug}`)).status()).toBe(404);

	expect(
		await submit('/app/agents?/birth', {
			name: 'Ghost',
			purpose: 'Haunt',
			userId: 'someone-else'
		})
	).toMatchObject({ type: 'failure', status: 400 });

	// The same form without the smuggled field is accepted: the refusal is about the field.
	expect(await submit('/app/places?/create', { slug, title: 'Honest' })).toMatchObject({
		type: 'redirect'
	});
});

test('a place nobody opened is not found, and stays that way', async ({ page }) => {
	await signInFresh(page);
	const slug = unique('never-opened');
	const placeId = crypto.randomUUID();
	for (const ref of [slug, placeId]) {
		expect((await page.request.get(`/api/places/${ref}`)).status()).toBe(404);
		// Asking twice changes nothing: the first ask created nothing to find.
		expect((await page.request.get(`/api/places/${ref}`)).status()).toBe(404);
	}
});
