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

// The JSON agents API the Expo app builds against (docs/neon/expo-client.md, questions.md Q5).

test('the agents API: birth, list, profile, amend, and the amendment in the trail', async ({
	page
}) => {
	await signInFresh(page);
	const api = page.request;
	const handle = unique('scout');

	const born = await api.post('/api/agents', {
		data: { handle, name: 'Scout', purpose: 'Find gardening forums' }
	});
	expect(born.status()).toBe(201);
	const birthJson = await born.json();
	expect(birthJson.agent).toEqual({
		handle,
		address: `agent:${handle}`,
		name: 'Scout',
		purpose: 'Find gardening forums',
		bornAt: expect.any(String)
	});
	expect(birthJson.receipt).toMatchObject({ verb: 'create', target: `agent:${handle}` });

	const profile = await (await api.get(`/api/agents/${handle}`)).json();
	expect(profile.profile).toMatchObject({ handle, version: 1, discoverable: true });

	const amended = await api.patch(`/api/agents/${handle}`, {
		data: { name: 'Scout II', discoverable: false }
	});
	expect(amended.status()).toBe(200);
	const amendJson = await amended.json();
	expect(amendJson.profile).toMatchObject({ name: 'Scout II', discoverable: false, version: 2 });
	expect(amendJson.receipt).toMatchObject({ verb: 'update', targetVersion: 2 });

	// The listing is a projection the home delivers through its outbox, so it may land a moment later.
	await expect
		.poll(async () => (await (await api.get('/api/agents')).json()).items[0]?.name)
		.toBe('Scout II');

	const trail = await (await api.get(`/api/agents/${handle}/trail`)).json();
	expect(trail.items.map((receipt: { verb: string }) => receipt.verb)).toEqual([
		'update',
		'create'
	]);
	expect(trail.next).toBeNull();
});

test('the agents API pages a list with no gaps or repeats', async ({ page }) => {
	await signInFresh(page);
	const api = page.request;
	const handles = [unique('a'), unique('b'), unique('c')];
	for (const handle of handles) {
		expect(
			(await api.post('/api/agents', { data: { handle, name: 'N', purpose: 'P' } })).status()
		).toBe(201);
	}

	const seen: string[] = [];
	let cursor = '';
	do {
		const page = await (await api.get(`/api/agents?limit=2&cursor=${cursor}`)).json();
		seen.push(...page.items.map((agent: { handle: string }) => agent.handle));
		cursor = page.next ?? '';
	} while (cursor);

	expect(seen).toEqual([...handles].reverse());
});

test('the agents API refuses what it must, in the documented shape', async ({ page, browser }) => {
	await signInFresh(page);
	const api = page.request;
	const handle = unique('scout');
	await api.post('/api/agents', { data: { handle, name: 'Scout', purpose: 'P' } });

	const refusals: [Promise<import('@playwright/test').APIResponse>, number, string][] = [
		// Unknown fields, including a handle change and an owner, are refused, never ignored.
		[api.patch(`/api/agents/${handle}`, { data: { handle: 'renamed' } }), 400, 'invalid_request'],
		[api.patch(`/api/agents/${handle}`, { data: { voice: 'calm' } }), 400, 'invalid_request'],
		[
			api.post('/api/agents', {
				data: { handle: unique('x'), name: 'N', purpose: 'P', organizationId: 'o' }
			}),
			400,
			'invalid_request'
		],
		[api.patch(`/api/agents/${handle}`, { data: {} }), 400, 'invalid_amendment'],
		[api.patch(`/api/agents/${handle}`, { data: { discoverable: 'no' } }), 400, 'invalid_request'],
		[
			api.post('/api/agents', { data: { handle, name: 'Again', purpose: 'P' } }),
			409,
			'handle_taken'
		],
		[
			api.post('/api/agents', { data: { handle: 'Bad!', name: 'N', purpose: 'P' } }),
			400,
			'invalid_birth'
		],
		[
			api.post('/api/agents', { headers: { 'content-type': 'application/xml' }, data: '<agent/>' }),
			415,
			'unsupported_media_type'
		],
		[api.get('/api/agents/nobody-here'), 404, 'not_found']
	];
	for (const [pending, status, code] of refusals) {
		const response = await pending;
		expect(response.status(), code).toBe(status);
		expect((await response.json()).error.code).toBe(code);
	}

	// Another organisation sees the same 404 as for an agent that does not exist.
	const stranger = await (await browser.newContext()).newPage();
	await signInFresh(stranger);
	for (const response of [
		await stranger.request.get(`/api/agents/${handle}`),
		await stranger.request.patch(`/api/agents/${handle}`, { data: { name: 'Mine now' } }),
		await stranger.request.get(`/api/agents/${handle}/trail`)
	]) {
		expect(response.status()).toBe(404);
	}

	// Signed out is 401, not 404.
	const anonymous = await (await browser.newContext()).newPage();
	const signedOut = await anonymous.request.get('/api/agents', {
		baseURL: page.url().replace(/\/app.*$/, '')
	});
	expect(signedOut.status()).toBe(401);
});
