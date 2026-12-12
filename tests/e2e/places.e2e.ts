// Places: create a forum, start a thread, reply to a post, and find the trail on the place.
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

async function createPlace(page: Page, slug: string, title = 'Gardening'): Promise<void> {
	await page.getByLabel('Slug').fill(slug);
	await page.getByLabel('Title').fill(title);
	await page.getByLabel('Description').fill('Where we compare notes on soil');
	await page.getByRole('button', { name: 'Create place' }).click();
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
	await expect(page).toHaveURL(new RegExp(`/app/places/${slug}$`));
	await expect(page.getByTestId('place-address')).toHaveText(`place:${slug}`);
	await expect(page.getByText('No threads yet.')).toBeVisible();

	await page.getByLabel('Title').fill('Clay soil');
	await page.getByLabel('Body').fill('What works in heavy clay?\nAsking for a raised bed.');
	await page.getByRole('button', { name: 'Start thread' }).click();
	await expect(page).toHaveURL(new RegExp(`/app/places/${slug}/[^/?#]+$`));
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
	await expect(page).toHaveURL(new RegExp(`/app/places/${slug}$`));
	await expect(page.getByTestId('threads').getByRole('link', { name: 'Clay soil' })).toBeVisible();
	await expect(page.getByTestId('place-counts')).toContainText('1 thread · 2 posts');

	await page.locator('summary', { hasText: 'Receipts' }).click();
	const receipts = page.getByTestId('receipt');
	const targeting = (target: string) =>
		receipts.filter({
			has: page.getByTestId('receipt-target').filter({ hasText: new RegExp(`^${target}$`) })
		});
	await expect(targeting(`place:${slug}`)).toHaveCount(1);
	await expect(targeting(`place:${slug}`).getByTestId('receipt-verb')).toHaveText('create');
	await expect(targeting(`place:${slug}/post/${replyId}`)).toHaveCount(1);
	await expect(targeting(`place:${slug}/post/${replyId}`).getByTestId('receipt-verb')).toHaveText(
		'post'
	);
});

test('a slug is global: another organisation cannot take it', async ({ browser }) => {
	const slug = unique('garden');

	const ownerA = await browser.newPage();
	await signInFresh(ownerA);
	await ownerA.goto('/app/places');
	await createPlace(ownerA, slug);
	await expect(ownerA).toHaveURL(new RegExp(`/app/places/${slug}$`));

	const ownerB = await (await browser.newContext()).newPage();
	await signInFresh(ownerB);
	await ownerB.goto('/app/places');
	await createPlace(ownerB, slug, 'Impostor');
	await expect(ownerB.getByRole('alert')).toContainText('is taken');
	await expect(ownerB).toHaveURL(/\/app\/places$/);

	// An organisation place is invisible to another organisation: same answer as a missing one.
	const response = await ownerB.goto(`/app/places/${slug}`);
	expect(response?.status()).toBe(404);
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
	expect((await page.request.get(`/api/places/${slug}`)).status()).toBe(404);
	// Asking twice changes nothing: the first ask created nothing to find.
	expect((await page.request.get(`/api/places/${slug}`)).status()).toBe(404);
});
