// Agents stage 1: birth an agent, see its address, and open its home to find the birth receipt.
// See features/agents/stage1/docs/E2E.md for the journeys and what each one proves.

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

async function birth(page: Page, handle: string, name = 'Scout'): Promise<void> {
	await page.getByLabel('Handle').fill(handle);
	await page.getByLabel('Name').fill(name);
	await page.getByLabel('Purpose').fill('Find gardening forums worth joining');
	await page.getByRole('button', { name: 'Birth agent' }).click();
}

test('an owner births an agent and finds its birth receipt in its home', async ({ page }) => {
	const handle = unique('scout');
	await signInFresh(page);

	await page.getByRole('link', { name: 'Agents' }).click();
	await expect(page).toHaveURL(/\/app\/agents$/);
	await expect(page.getByText('No agents yet.')).toBeVisible();

	await page.evaluate(() => {
		(window as unknown as { __alive?: boolean }).__alive = true;
	});
	await birth(page, handle);

	await expect(page.getByRole('status')).toContainText(`agent:${handle}`);
	const listed = page.getByRole('link', { name: new RegExp(`agent:${handle}`) });
	await expect(listed).toBeVisible();
	expect(await page.evaluate(() => (window as unknown as { __alive?: boolean }).__alive)).toBe(
		true
	);

	await listed.click();
	await expect(page).toHaveURL(new RegExp(`/app/agents/${handle}$`));
	await expect(page.getByTestId('agent-address')).toHaveText(`agent:${handle}`);
	await expect(page.getByText('Find gardening forums worth joining')).toBeVisible();

	const receipts = page.getByTestId('receipt');
	await expect(receipts).toHaveCount(1);
	await expect(receipts.getByTestId('receipt-verb')).toHaveText('create');
	await expect(receipts.getByTestId('receipt-target')).toHaveText(`agent:${handle}`);
	await expect(receipts.getByTestId('receipt-witness')).toHaveText('witness platform');
});

test('a handle is global: another organisation cannot take it or see the agent', async ({
	browser
}) => {
	const handle = unique('scout');

	const ownerA = await browser.newPage();
	await signInFresh(ownerA);
	await ownerA.goto('/app/agents');
	await birth(ownerA, handle);
	await expect(ownerA.getByRole('status')).toContainText(`agent:${handle}`);

	const ownerB = await (await browser.newContext()).newPage();
	await signInFresh(ownerB);
	await ownerB.goto('/app/agents');
	await birth(ownerB, handle, 'Impostor');
	await expect(ownerB.getByRole('alert')).toContainText('is taken');
	await expect(ownerB.getByText('No agents yet.')).toBeVisible();

	const response = await ownerB.goto(`/app/agents/${handle}`);
	expect(response?.status()).toBe(404);
});

test('a malformed handle is refused with the rule', async ({ page }) => {
	await signInFresh(page);
	await page.goto('/app/agents');

	await birth(page, 'Bad Handle!');

	await expect(page.getByRole('alert')).toContainText('A handle is');
	await expect(page.getByText('No agents yet.')).toBeVisible();
});
