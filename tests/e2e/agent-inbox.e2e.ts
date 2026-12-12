// Agents stage 3: the unified inbox. Chat and a signed webhook land in one item store, searchable
// and graphed. See features/agents/stage3/docs/E2E.md for the journeys and what each one proves.

import { createHmac } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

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

/** Births an agent and returns its id (ADR 0007). */
async function birth(api: APIRequestContext): Promise<string> {
	const born = await api.post('/api/agents', {
		data: { name: 'Scout', purpose: 'Find gardening forums' }
	});
	expect(born.status()).toBe(201);
	return (await born.json()).agent.id;
}

/** What an outside system does: sign the exact bytes, send them. */
function hook(api: APIRequestContext, agentId: string, payload: string, secret: string) {
	return api.post(`/hooks/agents/${agentId}`, {
		headers: {
			'content-type': 'application/json',
			'x-webhook-signature': createHmac('sha256', secret).update(payload).digest('hex')
		},
		data: payload
	});
}

const welcome = JSON.stringify({
	id: 'evt_1',
	type: 'instruction',
	source: 'zapier',
	subject: 'Welcome',
	text: 'Post a welcome message in place:allotment-swap'
});

interface WireEntry {
	id: string;
	channel: string;
	author: string;
	trust: string;
	snippet: { text: string; hit: boolean }[] | null;
}

test('the inbox API: a signed webhook and chat in one store, searched and graphed', async ({
	page
}) => {
	await signInFresh(page);
	const api = page.request;
	const agentId = await birth(api);

	// No secret yet: the agent refuses every delivery until its owner makes one.
	const early = await hook(api, agentId, welcome, 'guess');
	expect(early.status()).toBe(400);
	expect((await early.json()).error.code).toBe('hook_not_configured');

	const made = await api.post(`/api/agents/${agentId}/hook`, { data: {} });
	expect(made.status()).toBe(200);
	const { secret, url, receipt } = await made.json();
	expect(secret).toMatch(/^[0-9a-f]{64}$/);
	expect(url).toMatch(new RegExp(`/hooks/agents/${agentId}$`));
	expect(receipt).toMatchObject({ verb: 'update', target: `agent:${agentId}/hook` });
	expect((await (await api.get(`/api/agents/${agentId}/hook`)).json()).secret).toBe(secret);

	const delivered = await hook(api, agentId, welcome, secret);
	expect(delivered.status()).toBe(202);
	const first = await delivered.json();
	expect(first).toEqual({
		id: expect.any(String),
		receiptId: expect.any(String),
		duplicate: false
	});

	// A redelivery is the same item; a wrong signature stores nothing.
	expect(await (await hook(api, agentId, welcome, secret)).json()).toEqual({
		...first,
		duplicate: true
	});
	const forged = await hook(api, agentId, welcome.replace('welcome', 'goodbye'), 'not-the-secret');
	expect(forged.status()).toBe(400);
	expect((await forged.json()).error.code).toBe('invalid_signature');

	// Chat is an item too, and its contract is unchanged.
	const sent = await api.post(`/api/agents/${agentId}/messages`, {
		data: { body: 'How is the allotment forum going?', clientId: crypto.randomUUID() }
	});
	expect(sent.status()).toBe(202);
	const { message } = await sent.json();
	await expect
		.poll(
			async () => (await (await api.get(`/api/agents/${agentId}/messages`)).json()).items.length
		)
		.toBe(2);

	const inbox = await (await api.get(`/api/agents/${agentId}/inbox`)).json();
	expect(inbox.next).toBeNull();
	// The agent's own reply is `self` (stage 6): never an instruction, never someone else's content.
	expect(inbox.items.map((item: WireEntry) => [item.channel, item.author, item.trust])).toEqual([
		['chat', `agent:${agentId}`, 'self'],
		['chat', message.author, 'instruction'],
		['webhook', 'hook:zapier', 'instruction']
	]);

	const found = await (await api.get(`/api/agents/${agentId}/inbox?q=welcom`)).json();
	expect(found.items.map((item: WireEntry) => item.id)).toEqual([first.id]);
	const hits = found.items[0].snippet.filter((part: { hit: boolean }) => part.hit);
	expect(hits.length).toBeGreaterThan(0);
	for (const part of hits) expect(part.text).toMatch(/^welcome$/i);
	expect(
		(await (await api.get(`/api/agents/${agentId}/inbox?author=hook:zapier`)).json()).items
	).toHaveLength(1);
	expect(
		(await (await api.get(`/api/agents/${agentId}/inbox?channel=chat&limit=1`)).json()).next
	).not.toBeNull();

	// Who sent it and what it names; and what the owner's chat message caused.
	const item = await (await api.get(`/api/agents/${agentId}/inbox/${first.id}`)).json();
	expect(item.item).toMatchObject({ channel: 'webhook', body: expect.stringMatching(/welcome/) });
	expect(item.edges).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ kind: 'from', to: 'hook:zapier' }),
			expect.objectContaining({ kind: 'mentions', to: 'place:allotment-swap' })
		])
	);
	const chat = await (await api.get(`/api/agents/${agentId}/inbox/${message.id}`)).json();
	expect(chat.caused.items.map((entry: WireEntry) => entry.author)).toEqual([`agent:${agentId}`]);
	expect(chat.caused.receipts[0]).toMatchObject({ actor: `agent:${agentId}`, depth: 1 });

	// The trail records the webhook's arrival by its sender.
	const trail = await (await api.get(`/api/agents/${agentId}/trail`)).json();
	expect(trail.items).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				verb: 'post',
				actor: 'hook:zapier',
				target: `agent:${agentId}/inbox/${first.id}`
			})
		])
	);
});

test('the inbox API refuses what it must, in the documented shape', async ({ page, browser }) => {
	await signInFresh(page);
	const api = page.request;
	const agentId = await birth(api);
	const base = `/api/agents/${agentId}/inbox`;

	for (const [path, status, code] of [
		[`${base}?cursor=x`, 400, 'invalid_request'],
		[`${base}?author=bob`, 400, 'invalid_query'],
		[`${base}?q=***`, 400, 'invalid_query'],
		[`${base}/no-such-item`, 404, 'not_found'],
		['/api/agents/nobody-here/inbox', 404, 'not_found']
	] as const) {
		const response = await api.get(path);
		expect(response.status(), path).toBe(status);
		expect((await response.json()).error.code).toBe(code);
	}

	// The internal mail route does not exist from outside.
	const smuggled = await api.post('/hooks/mail', {
		headers: { 'content-type': 'message/rfc822', 'x-agent-mail-token': 'guess' },
		data: 'From: x@y.z\r\n\r\nhi'
	});
	expect(smuggled.status()).toBe(404);
	// An unknown agent's webhook is not found.
	expect((await hook(api, 'nobody-here', welcome, 'x')).status()).toBe(404);

	// Another organisation sees the same 404 as for an agent that does not exist.
	const stranger = await (await browser.newContext()).newPage();
	await signInFresh(stranger);
	for (const response of [
		await stranger.request.get(base),
		await stranger.request.get(`/api/agents/${agentId}/hook`),
		await stranger.request.post(`/api/agents/${agentId}/hook`, { data: {} })
	]) {
		expect(response.status()).toBe(404);
	}
});

test('an owner makes a webhook secret, then finds and opens what arrived', async ({ page }) => {
	await signInFresh(page);
	const agentId = await birth(page.request);

	await page.goto(`/app/agents/${agentId}`);
	await expect(page.getByText('Nothing has arrived yet.')).toBeVisible();
	await expect(page.getByTestId('hook-url')).toContainText(`/hooks/agents/${agentId}`);
	await page.evaluate(() => {
		(window as unknown as { __alive?: boolean }).__alive = true;
	});

	await page.getByRole('button', { name: 'Make a secret' }).click();
	const secret = (await page.getByTestId('hook-secret').textContent())?.trim() ?? '';
	expect(secret).toMatch(/^[0-9a-f]{64}$/);
	await expect(page.getByRole('button', { name: 'Rotate secret' })).toBeVisible();

	expect((await hook(page.request, agentId, welcome, secret)).status()).toBe(202);
	await page.getByRole('button', { name: 'Refresh' }).click();
	const entries = page.getByTestId('inbox-entry');
	await expect(entries).toHaveCount(1);
	await expect(entries.first().getByTestId('inbox-channel')).toHaveText('webhook');

	await page.getByRole('searchbox', { name: 'Search the inbox' }).fill('welcome');
	await page.getByRole('button', { name: 'Search' }).click();
	await expect(entries.first().locator('mark').first()).toHaveText('Welcome');

	await entries.first().click();
	await expect(page.getByTestId('inbox-body')).toHaveText(
		'Post a welcome message in place:allotment-swap'
	);
	await expect(page.getByTestId('edge')).toContainText('place:allotment-swap');
	await page.getByTestId('edge-from').click();
	await expect(page.getByTestId('inbox-filter')).toContainText('hook:zapier');
	await expect(entries).toHaveCount(1);

	expect(await page.evaluate(() => (window as unknown as { __alive?: boolean }).__alive)).toBe(
		true
	);
});
