// Pending feedback on a submit: the disable that stops a second submit, and the busy state that
// says so.
//
// End-to-end rather than a unit test because the guarantee only exists as a composition — the form
// tracking `use:enhance` and the button reading that state. Each part is trivial alone and neither is
// the thing that matters, which is that someone hammering a button gets one invitation rather than
// three.
//
// Both assertions are made while the action is deliberately held open. Without that the window being
// tested closes in a few milliseconds on a local server, and the test would pass whether or not the
// feature worked.

import { expect, test, type Page } from '@playwright/test';

/** `DEV_OTP` fixes the code in the e2e environment (see `preview:e2e`). */
const OTP = '111111';

function uniqueEmail(prefix: string): string {
	return `${prefix}-${crypto.randomUUID().slice(0, 8)}@example.com`;
}

async function signInFresh(page: Page, email: string): Promise<void> {
	await page.goto('/login');
	await page.getByLabel('Email address').fill(email);
	await page.getByRole('button', { name: 'Send one-time code' }).click();
	await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
	await page.getByLabel('One-time code').fill(OTP);
	await page.getByRole('button', { name: 'Verify and continue' }).click();
	await expect(page).toHaveURL(/\/app$/);
}

/**
 * Holds every form POST open until the returned function is called.
 *
 * The action still runs for real — the request is forwarded and only the response is withheld — so
 * what the test observes is the true in-flight state of a real submit, not a mock of one.
 */
async function holdActions(page: Page): Promise<() => void> {
	let release: () => void = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));

	await page.route('**/*', async (route, request) => {
		if (request.method() !== 'POST') return route.continue();
		const response = await route.fetch();
		await held;
		await route.fulfill({ response });
	});

	return release;
}

test('a submit button disables and reports itself busy while its action runs', async ({ page }) => {
	await signInFresh(page, uniqueEmail('owner'));
	await page.goto('/app/settings/organisation');

	await page.getByLabel('Name', { exact: true }).fill('Northwind Trading');

	const release = await holdActions(page);
	const save = page.getByRole('button', { name: 'Save details' });
	await save.click();

	await expect(save).toBeDisabled();
	// What a screen reader gets; the spinner is decorative and announces nothing.
	await expect(save).toHaveAttribute('aria-busy', 'true');

	release();
	await expect(page.getByText('Organisation details saved.')).toBeVisible();
	await expect(save).toBeEnabled();
});

test('clicking a submit three times in a row sends one invitation, not three', async ({ page }) => {
	await signInFresh(page, uniqueEmail('owner'));
	await page.goto('/app/settings/organisation');

	const invited = uniqueEmail('invitee');
	await page.getByLabel('Email').fill(invited);

	const posts: string[] = [];
	page.on('request', (request) => {
		if (request.method() === 'POST') posts.push(request.url());
	});

	const release = await holdActions(page);
	const send = page.getByRole('button', { name: 'Send invitation' });

	// The impatient user. Only the first click can land: the rest arrive after the button is
	// disabled, and `dispatchEvent` fires them regardless of that, so this tests the guard rather
	// than Playwright's own politeness about clicking disabled elements.
	await send.click();
	await send.dispatchEvent('click');
	await send.dispatchEvent('click');

	release();
	await expect(page.getByRole('rowheader', { name: invited })).toHaveCount(1);
	expect(posts).toHaveLength(1);
});
