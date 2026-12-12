// Agents stage 2: chat with an agent. The owner sends a message, the home stores it with a receipt,
// and the agent replies, caused by it. See features/agents/stage2/docs/E2E.md for the journeys and
// what each one proves. Since stage 6 the reply is a real turn: the message goes through the turns
// Queue to the model, which in the e2e environment (no key, not production) is the fake model. A
// message that asks for no action gets its rehearsal reply (features/agents/stage6/docs/E2E.md).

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

/** The fake model's plain reply to `said` on the `plan` route (Claude Haiku 5.5 comes first). */
function rehearsal(said: string): string {
	return `(Rehearsal: no model was called.) Claude Haiku 5.5 would answer: "${said}"`;
}

/** Births an agent and returns its id (ADR 0007). */
async function birth(api: APIRequestContext): Promise<string> {
	const born = await api.post('/api/agents', {
		data: { name: 'Scout', purpose: 'Find gardening forums' }
	});
	expect(born.status()).toBe(201);
	return (await born.json()).agent.id;
}

interface WireMessage {
	id: string;
	author: string;
	body: string;
	status: string;
	causeId: string | null;
	cursor: string;
}

test('the chat API: send, retry, and catch up on the reply by polling', async ({ page }) => {
	await signInFresh(page);
	const api = page.request;
	const agentId = await birth(api);
	const clientId = crypto.randomUUID();

	const sent = await api.post(`/api/agents/${agentId}/messages`, {
		data: { body: '  Find me an allotment forum ', clientId }
	});
	expect(sent.status()).toBe(202);
	const { message, receipt } = await sent.json();
	expect(message).toEqual({
		id: expect.any(String),
		agent: `agent:${agentId}`,
		author: expect.stringMatching(/^user:/),
		body: 'Find me an allotment forum',
		createdAt: expect.any(String),
		causeId: null,
		status: 'delivered',
		reason: null,
		clientId,
		// Stage 7: where a reply's instruction came from when it was not chat; null for chat.
		answering: null,
		cursor: expect.any(String)
	});
	expect(receipt).toMatchObject({
		verb: 'post',
		actor: message.author,
		target: `agent:${agentId}/message/${message.id}`,
		depth: 0
	});

	// A retry is the same message and the same receipt, never a second one.
	const retried = await api.post(`/api/agents/${agentId}/messages`, {
		data: { body: 'Find me an allotment forum', clientId }
	});
	expect(retried.status()).toBe(202);
	expect((await retried.json()).receipt.id).toBe(receipt.id);

	// Polling after the message's own cursor brings it back answered, then the reply. The turn runs
	// through the Queue, so it can take a few seconds.
	let caughtUp: WireMessage[] = [];
	await expect
		.poll(
			async () => {
				const feed = await api.get(`/api/agents/${agentId}/messages?after=${message.cursor}`);
				caughtUp = (await feed.json()).items;
				return caughtUp.map((item) => [item.author, item.status, item.body]);
			},
			{ timeout: 30_000 }
		)
		.toEqual([
			[message.author, 'answered', 'Find me an allotment forum'],
			[`agent:${agentId}`, 'delivered', rehearsal('Find me an allotment forum')]
		]);
	expect(caughtUp[0].id).toBe(message.id);
	expect(caughtUp[1].causeId).toBe(message.id);

	// Nothing new after the last cursor.
	const quiet = await (
		await api.get(`/api/agents/${agentId}/messages?after=${caughtUp[1].cursor}`)
	).json();
	expect(quiet).toEqual({ items: [], next: null });

	// The whole conversation pages from the start.
	const firstPage = await (await api.get(`/api/agents/${agentId}/messages?limit=1`)).json();
	expect(firstPage.items).toHaveLength(1);
	expect(firstPage.next).toEqual(expect.any(String));

	// The trail: the agent's post, caused by the owner's, one link down the chain.
	const trail = await (await api.get(`/api/agents/${agentId}/trail`)).json();
	expect(trail.items.slice(0, 2)).toMatchObject([
		{
			verb: 'post',
			actor: `agent:${agentId}`,
			causeId: receipt.id,
			rootCauseId: receipt.id,
			depth: 1
		},
		{ id: receipt.id, verb: 'post', actor: message.author }
	]);
	expect(trail.items.filter((item: { verb: string }) => item.verb === 'post')).toHaveLength(2);
});

test('the chat API refuses what it must, in the documented shape', async ({ page, browser }) => {
	await signInFresh(page);
	const api = page.request;
	const agentId = await birth(api);
	const url = `/api/agents/${agentId}/messages`;
	await api.post(url, { data: { body: 'first', clientId: 'c-1' } });

	const refusals: [Promise<import('@playwright/test').APIResponse>, number, string][] = [
		// Owner and actor come from the session; anything else is refused, never ignored.
		[
			api.post(url, { data: { body: 'hi', clientId: 'c-2', organizationId: 'o' } }),
			400,
			'invalid_request'
		],
		[
			api.post(url, { data: { body: 'hi', clientId: 'c-2', actor: 'agent:x' } }),
			400,
			'invalid_request'
		],
		[api.post(url, { data: { body: 'hi', clientId: 'c-2', userId: 'u' } }), 400, 'invalid_request'],
		[api.post(url, { data: { body: 'hi', clientId: 'c-2', to: 'x' } }), 400, 'invalid_request'],
		[api.post(url, { data: { body: 'hi' } }), 400, 'invalid_request'],
		[api.post(url, { data: { body: '   ', clientId: 'c-2' } }), 400, 'invalid_message'],
		[api.post(url, { data: { body: 'x'.repeat(4001), clientId: 'c-2' } }), 400, 'invalid_message'],
		[api.post(url, { data: { body: 'hi', clientId: 'not ok' } }), 400, 'invalid_message'],
		[
			api.post(url, { data: { body: 'not the first', clientId: 'c-1' } }),
			409,
			'client_id_conflict'
		],
		[
			// Form-like types (text/plain) never get this far: SvelteKit's CSRF check refuses them first.
			api.post(url, { headers: { 'content-type': 'application/xml' }, data: '<message/>' }),
			415,
			'unsupported_media_type'
		],
		[api.get(`${url}?cursor=abc`), 400, 'invalid_request'],
		[
			api.post('/api/agents/nobody-here/messages', { data: { body: 'hi', clientId: 'c' } }),
			404,
			'not_found'
		]
	];
	for (const [pending, status, code] of refusals) {
		const response = await pending;
		expect(response.status(), code).toBe(status);
		expect((await response.json()).error.code).toBe(code);
	}

	// Nothing refused was stored.
	const feed = await (await api.get(url)).json();
	expect(feed.items.filter((item: WireMessage) => item.author.startsWith('user:'))).toHaveLength(1);

	// Another organisation sees the same 404 as for an agent that does not exist.
	const stranger = await (await browser.newContext()).newPage();
	await signInFresh(stranger);
	for (const response of [
		await stranger.request.get(url),
		await stranger.request.post(url, { data: { body: 'hi', clientId: 'c-9' } })
	]) {
		expect(response.status()).toBe(404);
		expect((await response.json()).error.code).toBe('not_found');
	}
});

test('an owner chats with an agent in the console and sees the reply arrive', async ({ page }) => {
	await signInFresh(page);
	const agentId = await birth(page.request);

	await page.goto(`/app/agents/${agentId}`);
	await expect(page.getByText(`No messages yet. Say something to agent:${agentId}.`)).toBeVisible();
	await page.evaluate(() => {
		(window as unknown as { __alive?: boolean }).__alive = true;
	});

	await page.getByPlaceholder(`Message agent:${agentId}`).fill('Hello, Scout');
	await page.getByRole('button', { name: 'Send' }).click();

	const messages = page.getByTestId('chat-message');
	await expect(messages).toHaveCount(2, { timeout: 30_000 });
	await expect(messages.nth(0)).toHaveAttribute('data-author', 'owner');
	await expect(messages.nth(0).getByTestId('chat-body')).toHaveText('Hello, Scout');
	await expect(messages.nth(0).getByTestId('chat-status')).toHaveText('answered');
	await expect(messages.nth(1)).toHaveAttribute('data-author', 'agent');
	await expect(messages.nth(1).getByTestId('chat-body')).toHaveText(rehearsal('Hello, Scout'));
	await expect(page.getByPlaceholder(`Message agent:${agentId}`)).toHaveValue('');

	// Sent and answered without throwing the document away.
	expect(await page.evaluate(() => (window as unknown as { __alive?: boolean }).__alive)).toBe(
		true
	);

	// The conversation is in the home, so it is there after a fresh visit.
	await page.goto(`/app/agents/${agentId}`);
	await expect(page.getByTestId('chat-message')).toHaveCount(2);
});
