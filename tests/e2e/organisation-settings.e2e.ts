// Renaming an organisation, and the settings shell it now lives in.
//
// Worth an end-to-end test rather than a unit test for the same reason the invitation journey is:
// the parts are individually trivial and the seams are where this goes wrong. A form that submits
// what the server already holds looks identical, from the outside, to a form that saved correctly —
// which is exactly the bug this suite caught during development, where re-seeding the fields from
// the loaded data silently reverted what had been typed before it was submitted.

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

test('settings sends an arriving reader to the organisation section', async ({ page }) => {
	await signInFresh(page, uniqueEmail('owner'));

	await page.getByRole('link', { name: 'Settings' }).click();

	await expect(page).toHaveURL(/\/app\/settings\/organisation$/);
	// The top-level item stays lit while a section below it is open.
	await expect(page.getByRole('link', { name: 'Settings' })).toHaveAttribute(
		'aria-current',
		'page'
	);
});

test('the settings sections are reachable from one another without a document load', async ({
	page
}) => {
	await signInFresh(page, uniqueEmail('owner'));
	await page.goto('/app/settings/organisation');

	// Marks the live document. A full reload would discard it, which is what this asserts against.
	await page.evaluate(() => {
		(window as unknown as { __alive?: boolean }).__alive = true;
	});

	await page.getByRole('link', { name: 'Billing', exact: true }).click();
	await expect(page).toHaveURL(/\/app\/settings\/billing$/);
	await expect(page.getByRole('heading', { name: 'Plans' })).toBeVisible();

	expect(await page.evaluate(() => (window as unknown as { __alive?: boolean }).__alive)).toBe(
		true
	);
});

test('an admin renames the organisation and the stored name comes back', async ({ page }) => {
	await signInFresh(page, uniqueEmail('owner'));
	await page.goto('/app/settings/organisation');

	const name = `Northwind ${crypto.randomUUID().slice(0, 8)}`;
	await page.getByLabel('Name', { exact: true }).fill(name);
	await page.getByRole('button', { name: 'Save details' }).click();

	await expect(page.getByText('Organisation details saved.')).toBeVisible();

	// Reloaded rather than trusted: the assertion above only proves the action reported success, and
	// the point of the test is that something was written.
	await page.reload();
	await expect(page.getByLabel('Name', { exact: true })).toHaveValue(name);
});

test('a typed URL name is normalised, and the field shows what was actually stored', async ({
	page
}) => {
	await signInFresh(page, uniqueEmail('owner'));
	await page.goto('/app/settings/organisation');

	const suffix = crypto.randomUUID().slice(0, 8);
	await page.getByLabel('Name', { exact: true }).fill('Northwind Trading');
	await page.getByLabel('URL name').fill(`  Northwind Trading Co. ${suffix}!  `);
	await page.getByRole('button', { name: 'Save details' }).click();

	await expect(page.getByText('Organisation details saved.')).toBeVisible();
	await expect(page.getByLabel('URL name')).toHaveValue(`northwind-trading-co-${suffix}`);
});

test('a URL name another organisation already holds is refused, and the typed value survives', async ({
	page,
	browser
}) => {
	// A second organisation, to own the slug this one will reach for.
	const other = await (await browser.newContext()).newPage();
	await signInFresh(other, uniqueEmail('holder'));
	await other.goto('/app/settings/organisation');
	const taken = `taken-${crypto.randomUUID().slice(0, 8)}`;
	await other.getByLabel('URL name').fill(taken);
	await other.getByRole('button', { name: 'Save details' }).click();
	await expect(other.getByText('Organisation details saved.')).toBeVisible();

	await signInFresh(page, uniqueEmail('owner'));
	await page.goto('/app/settings/organisation');
	const before = await page.getByLabel('URL name').inputValue();

	await page.getByLabel('URL name').fill(taken);
	await page.getByRole('button', { name: 'Save details' }).click();

	await expect(page.getByRole('alert')).toContainText('already in use');
	// Still what was typed, not what is stored: being handed the field back empty or reverted is how
	// a refusal turns into a resubmission of the value that was already there.
	await expect(page.getByLabel('URL name')).toHaveValue(taken);

	await page.reload();
	await expect(page.getByLabel('URL name')).toHaveValue(before);
});

test('a name of nothing but punctuation is refused', async ({ page }) => {
	await signInFresh(page, uniqueEmail('owner'));
	await page.goto('/app/settings/organisation');

	await page.getByLabel('Name', { exact: true }).fill('!!!');
	await page.getByLabel('URL name').fill('!!!');
	await page.getByRole('button', { name: 'Save details' }).click();

	await expect(page.getByRole('alert')).toBeVisible();
});
