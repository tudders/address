import { expect, test } from '@playwright/test';

test('landing page leads to passwordless sign in', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { name: /agents roam/i })).toBeVisible();
	await page.getByRole('link', { name: 'Sign in' }).click();
	await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
});

test('a missing app file is never cached, so a page loaded mid-deploy recovers on reload', async ({
	request
}) => {
	// Built files are immutable for a year, but a 404 for one is not a file: cached as immutable, a
	// browser that asked during a deploy keeps an app that cannot start (2026-12-14).
	const missing = await request.get('/_app/immutable/chunks/not-a-chunk.js');
	expect(missing.status()).toBe(404);
	expect(missing.headers()['cache-control']).toBe('no-store');

	const html = await (await request.get('/login')).text();
	const chunk = html.match(/\/_app\/immutable\/[^"]+\.js/)?.[0];
	expect(chunk).toBeDefined();
	const present = await request.get(chunk!);
	expect(present.status()).toBe(200);
	expect(present.headers()['cache-control']).toContain('immutable');
});

test('protected application routes redirect to login', async ({ page }) => {
	await page.goto('/app');
	await expect(page).toHaveURL(/\/login$/);
});

test('email OTP authenticates and sign out clears the session', async ({ page }) => {
	await page.goto('/login');
	await page.getByLabel('Email address').fill('starter@example.com');
	await page.getByRole('button', { name: 'Send one-time code' }).click();
	await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();

	await page.getByLabel('One-time code').fill('111111');
	await page.getByRole('button', { name: 'Verify and continue' }).click();
	await expect(page).toHaveURL(/\/app$/);
	await expect(page.getByRole('heading', { name: 'Your product starts here.' })).toBeVisible();

	await page.getByRole('button', { name: 'Sign out' }).click();
	await expect(page).toHaveURL(/\/$/);
	await page.goto('/app');
	await expect(page).toHaveURL(/\/login$/);
});

test('email delivery failure stays on the email step and explains that no code was sent', async ({
	page
}) => {
	await page.route('**/api/auth/email-otp/send-verification-otp', async (route) => {
		await route.fulfill({
			status: 500,
			contentType: 'application/json',
			body: JSON.stringify({ message: 'Internal server error' })
		});
	});

	await page.goto('/login');
	await page.getByLabel('Email address').fill('person@example.com');
	await page.getByRole('button', { name: 'Send one-time code' }).click();

	await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
	await expect(page.getByRole('alert')).toHaveText(
		'Email sign-in is temporarily unavailable. No code was sent. Please try again later.'
	);
});
