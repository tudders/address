// Agents stage 3: the unified inbox. Chat and a signed webhook land in one item store, searchable
// and graphed. See features/agents/stage3/docs/E2E.md for the journeys and what each one proves.
// Stage 7 moved the webhook from the agent's single secret to an issued `content` hook, signed as
// Standard Webhooks v1 (features/agents/stage7/docs/E2E.md, "Updated suite").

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

/** What an outside system does: sign the exact bytes as Standard Webhooks v1, send them. */
function hook(api: APIRequestContext, path: string, payload: string, secret: string, id = 'evt_1') {
	const timestamp = Math.floor(Date.now() / 1000);
	const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
	const signature = createHmac('sha256', key)
		.update(`${id}.${timestamp}.${payload}`)
		.digest('base64');
	return api.post(path, {
		headers: {
			'content-type': 'application/json',
			'webhook-id': id,
			'webhook-timestamp': String(timestamp),
			'webhook-signature': `v1,${signature}`
		},
		data: payload
	});
}

/** Issues a `content` hook and returns its path and its secret, shown this once. */
async function issueHook(api: APIRequestContext, agentId: string) {
	const issued = await api.post(`/api/agents/${agentId}/hooks`, { data: { givenTo: 'Zapier' } });
	expect(issued.status()).toBe(201);
	const { hook: made, secret, receipt } = await issued.json();
	return {
		id: made.id as string,
		path: new URL(made.url).pathname,
		secret: secret as string,
		receipt
	};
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

	// An agent born after stage 7 has no legacy secret: its old URL finds no hook, and rotating is
	// retired.
	const legacyPath = `/hooks/agents/${agentId}`;
	const early = await hook(api, legacyPath, welcome, 'whsec_Z3Vlc3M=');
	expect(early.status()).toBe(404);
	expect((await early.json()).error.code).toBe('hook_not_found');
	const rotate = await api.post(`/api/agents/${agentId}/hook`, { data: {} });
	expect(rotate.status()).toBe(410);
	expect((await rotate.json()).error.code).toBe('gone');
	expect((await api.get(`/api/agents/${agentId}/hook`)).status()).toBe(404);

	const { id: hookId, path, secret, receipt } = await issueHook(api, agentId);
	const author = `hook:${hookId}`;
	expect(secret).toMatch(/^whsec_/);
	expect(path).toBe(`/hooks/agents/${agentId}/${hookId}`);
	expect(receipt).toMatchObject({ verb: 'grant', target: `agent:${agentId}/hook/${hookId}` });

	const delivered = await hook(api, path, welcome, secret);
	expect(delivered.status()).toBe(202);
	const first = await delivered.json();
	expect(first).toEqual({
		id: expect.any(String),
		receiptId: expect.any(String),
		duplicate: false,
		trust: 'content'
	});

	// A redelivery is the same item; a wrong signature stores nothing.
	expect(await (await hook(api, path, welcome, secret)).json()).toEqual({
		...first,
		duplicate: true
	});
	const forged = await hook(
		api,
		path,
		welcome.replace('welcome', 'goodbye'),
		'whsec_bm90LXRoZS1zZWNyZXQ=',
		'evt_2'
	);
	expect(forged.status()).toBe(401);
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
		['webhook', author, 'content']
	]);

	const found = await (await api.get(`/api/agents/${agentId}/inbox?q=welcom`)).json();
	expect(found.items.map((item: WireEntry) => item.id)).toEqual([first.id]);
	const hits = found.items[0].snippet.filter((part: { hit: boolean }) => part.hit);
	expect(hits.length).toBeGreaterThan(0);
	for (const part of hits) expect(part.text).toMatch(/^welcome$/i);
	expect(
		(await (await api.get(`/api/agents/${agentId}/inbox?author=${author}`)).json()).items
	).toHaveLength(1);
	expect(
		(await (await api.get(`/api/agents/${agentId}/inbox?channel=chat&limit=1`)).json()).next
	).not.toBeNull();

	// Who sent it and what it names; and what the owner's chat message caused.
	const item = await (await api.get(`/api/agents/${agentId}/inbox/${first.id}`)).json();
	expect(item.item).toMatchObject({ channel: 'webhook', body: expect.stringMatching(/welcome/) });
	expect(item.edges).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ kind: 'from', to: author }),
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
				actor: author,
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
	// An unknown agent's webhook is not found, at the old URL and at an issued hook's.
	expect((await hook(api, '/hooks/agents/nobody-here', welcome, 'whsec_eA==')).status()).toBe(404);
	expect(
		(await hook(api, '/hooks/agents/nobody-here/aaaaaaaaaaaaaaaa', welcome, 'whsec_eA==')).status()
	).toBe(404);

	// Another organisation sees the same 404 as for an agent that does not exist.
	const stranger = await (await browser.newContext()).newPage();
	await signInFresh(stranger);
	for (const response of [
		await stranger.request.get(base),
		await stranger.request.get(`/api/agents/${agentId}/hook`),
		await stranger.request.get(`/api/agents/${agentId}/hooks`),
		await stranger.request.post(`/api/agents/${agentId}/hooks`, { data: { givenTo: 'Mine' } })
	]) {
		expect(response.status()).toBe(404);
	}
});

test('an owner gives out a webhook, then finds and opens what arrived', async ({ page }) => {
	await signInFresh(page);
	const agentId = await birth(page.request);

	await page.goto(`/app/agents/${agentId}`);
	await expect(page.getByText('Nothing has arrived yet.')).toBeVisible();
	await expect(page.getByText('No webhooks given out yet.')).toBeVisible();
	await page.evaluate(() => {
		(window as unknown as { __alive?: boolean }).__alive = true;
	});

	await page.getByLabel('Give a webhook to').fill('Zapier');
	await page.getByRole('button', { name: 'Give out a webhook' }).click();
	const secret = (await page.getByTestId('hook-secret').textContent())?.trim() ?? '';
	expect(secret).toMatch(/^whsec_/);
	const issued = page.getByTestId('hook');
	await expect(issued).toHaveCount(1);
	const hookId = (await issued.getAttribute('data-hook-id')) ?? '';
	await expect(issued.getByTestId('hook-url')).toContainText(`/hooks/agents/${agentId}/${hookId}`);
	await expect(issued.getByTestId('hook-trust')).toHaveText('content');

	expect(
		(await hook(page.request, `/hooks/agents/${agentId}/${hookId}`, welcome, secret)).status()
	).toBe(202);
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
	await expect(page.getByTestId('inbox-filter')).toContainText(`hook:${hookId}`);
	await expect(entries).toHaveCount(1);

	expect(await page.evaluate(() => (window as unknown as { __alive?: boolean }).__alive)).toBe(
		true
	);
});
