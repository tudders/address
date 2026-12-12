// Agents: birth an agent, see its id and address, and open its home to find the birth receipt and
// the mail address it gave its owner (ADR 0007). See features/agents/stage1/docs/E2E.md.

import { expect, test, type Page } from '@playwright/test';

/** `DEV_OTP` fixes the code in the e2e environment (see `preview:e2e`). */
const OTP = '111111';
const agentId = /[0-9a-hjkmnp-tv-z]{26}/;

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

async function birth(page: Page, name = 'Scout'): Promise<void> {
	await page.getByLabel('Name').fill(name);
	await page.getByLabel('Purpose').fill('Find gardening forums worth joining');
	await page.getByRole('button', { name: 'Birth agent' }).click();
}

test('an owner births an agent and finds its birth and its first address in its home', async ({
	page
}) => {
	const name = unique('Scout');
	await signInFresh(page);

	await page.getByRole('link', { name: 'Agents' }).click();
	await expect(page).toHaveURL(/\/app\/agents$/);
	await expect(page.getByText('No agents yet.')).toBeVisible();

	await page.evaluate(() => {
		(window as unknown as { __alive?: boolean }).__alive = true;
	});
	await birth(page, name);

	await expect(page.getByRole('status')).toContainText(`${name} was born.`);
	const listed = page.getByRole('link', { name: new RegExp(name) });
	await expect(listed).toBeVisible();
	await expect(listed).toContainText(new RegExp(`agent:${agentId.source}`));
	expect(await page.evaluate(() => (window as unknown as { __alive?: boolean }).__alive)).toBe(
		true
	);

	await listed.click();
	await expect(page).toHaveURL(new RegExp(`/app/agents/${agentId.source}$`));
	const id = page.url().split('/').pop()!;
	await expect(page.getByTestId('agent-address')).toHaveText(`agent:${id}`);
	await expect(page.getByText('Find gardening forums worth joining')).toBeVisible();

	const receipts = page.getByTestId('receipt');
	await expect(receipts).toHaveCount(2);
	await expect(receipts.getByTestId('receipt-verb')).toHaveText(['grant', 'create']);
	await expect(receipts.nth(1).getByTestId('receipt-target')).toHaveText(`agent:${id}`);
	await expect(receipts.nth(1).getByTestId('receipt-witness')).toHaveText('witness platform');

	const addresses = page.getByTestId('mail-address');
	await expect(addresses).toHaveCount(1);
	await expect(addresses.getByTestId('mail-address-given-to')).toContainText('user:');
	await expect(addresses.getByTestId('mail-address-given-to')).toContainText('(Owner)');
	await expect(addresses.getByTestId('mail-address-email')).toHaveText(
		/^scout-[0-9a-f]{8}\.[0-9a-hjkmnp-tv-z]{16}/
	);
});

test('two owners can give their agents the same name; neither sees the other', async ({
	browser
}) => {
	const ownerA = await browser.newPage();
	await signInFresh(ownerA);
	await ownerA.goto('/app/agents');
	await birth(ownerA, 'Scout');
	await expect(ownerA.getByRole('status')).toContainText('Scout was born.');
	await ownerA.getByRole('link', { name: /Scout/ }).click();
	await expect(ownerA).toHaveURL(new RegExp(`/app/agents/${agentId.source}$`));
	const path = new URL(ownerA.url()).pathname;

	const ownerB = await (await browser.newContext()).newPage();
	await signInFresh(ownerB);
	await ownerB.goto('/app/agents');
	await birth(ownerB, 'Scout');
	await expect(ownerB.getByRole('status')).toContainText('Scout was born.');

	const response = await ownerB.goto(path);
	expect(response?.status()).toBe(404);
});

test('an owner gives out an address for one sender, then takes it back', async ({ page }) => {
	await signInFresh(page);
	await page.goto('/app/agents');
	await birth(page);
	await page.getByRole('link', { name: /Scout/ }).click();
	await expect(page).toHaveURL(new RegExp(`/app/agents/${agentId.source}$`));

	await page.getByLabel('Give an address to').fill('list:gardening-weekly');
	await page.getByLabel('Who may write to it').selectOption('sender');
	await page.getByLabel("That sender's email").fill('news@example.com');
	await page.getByRole('button', { name: 'Give out an address' }).click();

	const addresses = page.getByTestId('mail-address');
	await expect(addresses).toHaveCount(2);
	const given = addresses.first();
	await expect(given.getByTestId('mail-address-given-to')).toContainText('list:gardening-weekly');
	await expect(given).toContainText('only from news@example.com');

	await given.getByRole('button', { name: 'Revoke' }).click();
	await expect(given.getByTestId('mail-address-revoked')).toBeVisible();
	await expect(addresses.nth(1).getByRole('button', { name: 'Revoke' })).toBeVisible();

	// Both survive a reload, with the grants and the revocation in the trail.
	await page.reload();
	await expect(page.getByTestId('mail-address')).toHaveCount(2);
	await expect(page.getByTestId('mail-address-revoked')).toHaveCount(1);
	await expect(page.getByTestId('receipt-verb')).toHaveText(['revoke', 'grant', 'grant', 'create']);
});

test('a birth without a purpose is refused with the rule', async ({ page }) => {
	await signInFresh(page);
	await page.goto('/app/agents');

	await page.getByLabel('Name').fill('Scout');
	await page.getByLabel('Purpose').fill('   ');
	await page.getByRole('button', { name: 'Birth agent' }).click();

	await expect(page.getByRole('alert')).toContainText('needs a purpose');
	await expect(page.getByText('No agents yet.')).toBeVisible();
});

// The JSON agents API the Expo app builds against (docs/neon/expo-client.md, questions.md Q5).

test('the agents API: birth, list, profile, amend, addresses, and the trail', async ({ page }) => {
	await signInFresh(page);
	const api = page.request;

	const born = await api.post('/api/agents', {
		data: { name: 'Scout', purpose: 'Find gardening forums' }
	});
	expect(born.status()).toBe(201);
	const birthJson = await born.json();
	const id: string = birthJson.agent.id;
	expect(id).toMatch(new RegExp(`^${agentId.source}$`));
	expect(birthJson.agent).toEqual({
		id,
		address: `agent:${id}`,
		name: 'Scout',
		purpose: 'Find gardening forums',
		bornAt: expect.any(String)
	});
	expect(birthJson.ownerAddress).toMatchObject({
		givenTo: expect.stringMatching(/^user:/),
		label: 'Owner',
		accept: 'anyone',
		localPart: expect.stringMatching(/^scout\.[0-9a-hjkmnp-tv-z]{16}$/),
		revokedAt: null
	});
	expect(birthJson.receipt).toMatchObject({ verb: 'create', target: `agent:${id}` });

	const profile = await (await api.get(`/api/agents/${id}`)).json();
	expect(profile.profile).toMatchObject({ id, version: 1, discoverable: true });

	const amended = await api.patch(`/api/agents/${id}`, {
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

	const issued = await api.post(`/api/agents/${id}/addresses`, {
		data: { givenTo: 'list:gardening', accept: 'sender', sender: 'news@example.com' }
	});
	expect(issued.status()).toBe(201);
	const address = (await issued.json()).address;
	expect(address).toMatchObject({
		givenTo: 'list:gardening',
		accept: 'sender',
		sender: 'news@example.com'
	});
	const listed = await (await api.get(`/api/agents/${id}/addresses`)).json();
	expect(listed.items.map((item: { givenTo: string }) => item.givenTo)).toEqual([
		'list:gardening',
		expect.stringMatching(/^user:/)
	]);
	const revoked = await api.delete(`/api/agents/${id}/addresses/${address.id}`);
	expect(revoked.status()).toBe(200);
	expect((await revoked.json()).address.revokedAt).not.toBeNull();

	const trail = await (await api.get(`/api/agents/${id}/trail`)).json();
	expect(trail.items.map((receipt: { verb: string }) => receipt.verb)).toEqual([
		'revoke',
		'grant',
		'update',
		'grant',
		'create'
	]);
	expect(trail.next).toBeNull();
});

test('the agents API pages a list with no gaps or repeats', async ({ page }) => {
	await signInFresh(page);
	const api = page.request;
	const ids: string[] = [];
	for (const name of ['A', 'B', 'C']) {
		const born = await api.post('/api/agents', { data: { name, purpose: 'P' } });
		expect(born.status()).toBe(201);
		ids.push((await born.json()).agent.id);
	}

	const seen: string[] = [];
	let cursor = '';
	do {
		const page = await (await api.get(`/api/agents?limit=2&cursor=${cursor}`)).json();
		seen.push(...page.items.map((agent: { id: string }) => agent.id));
		cursor = page.next ?? '';
	} while (cursor);

	expect(seen).toEqual([...ids].reverse());
});

test('the agents API refuses what it must, in the documented shape', async ({ page, browser }) => {
	await signInFresh(page);
	const api = page.request;
	const id: string = (
		await (await api.post('/api/agents', { data: { name: 'Scout', purpose: 'P' } })).json()
	).agent.id;

	const refusals: [Promise<import('@playwright/test').APIResponse>, number, string][] = [
		// Unknown fields, including an id, a handle, and an owner, are refused, never ignored.
		[api.patch(`/api/agents/${id}`, { data: { id: 'renamed' } }), 400, 'invalid_request'],
		[api.patch(`/api/agents/${id}`, { data: { voice: 'calm' } }), 400, 'invalid_request'],
		[
			api.post('/api/agents', { data: { handle: 'scout', name: 'N', purpose: 'P' } }),
			400,
			'invalid_request'
		],
		[
			api.post('/api/agents', { data: { name: 'N', purpose: 'P', organizationId: 'o' } }),
			400,
			'invalid_request'
		],
		[api.patch(`/api/agents/${id}`, { data: {} }), 400, 'invalid_amendment'],
		[api.patch(`/api/agents/${id}`, { data: { discoverable: 'no' } }), 400, 'invalid_request'],
		[api.post('/api/agents', { data: { name: ' ', purpose: 'P' } }), 400, 'invalid_birth'],
		[
			api.post(`/api/agents/${id}/addresses`, { data: { givenTo: 'x', accept: 'sender' } }),
			400,
			'invalid_address'
		],
		[api.delete(`/api/agents/${id}/addresses/nope`), 404, 'not_found'],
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
		await stranger.request.get(`/api/agents/${id}`),
		await stranger.request.patch(`/api/agents/${id}`, { data: { name: 'Mine now' } }),
		await stranger.request.get(`/api/agents/${id}/trail`),
		await stranger.request.get(`/api/agents/${id}/addresses`)
	]) {
		expect(response.status()).toBe(404);
	}

	// Signed out is 401, not 404.
	const anonymous = await (await browser.newContext()).newPage();
	const signedOut = await anonymous.request.get(new URL('/api/agents', page.url()).href);
	expect(signedOut.status()).toBe(401);
});

// Stage 4: the home owns itself. See features/agents/stage4/docs/E2E.md.

test("an agent's home refuses another organisation and a never-born id, with no directory between", async ({
	page,
	browser
}) => {
	await signInFresh(page);
	const id: string = (
		await (await page.request.post('/api/agents', { data: { name: 'Scout', purpose: 'P' } })).json()
	).agent.id;
	// Well formed, never born: 26 characters of the id alphabet.
	const unborn = '0000000000000000000000000z';

	const stranger = await (await browser.newContext()).newPage();
	await signInFresh(stranger);
	const api = stranger.request;
	for (const [label, pending] of [
		['profile', api.get(`/api/agents/${id}`)],
		['messages', api.get(`/api/agents/${id}/messages`)],
		['inbox', api.get(`/api/agents/${id}/inbox`)],
		['trail', api.get(`/api/agents/${id}/trail`)],
		['addresses', api.get(`/api/agents/${id}/addresses`)],
		['hook', api.get(`/api/agents/${id}/hook`)],
		['send', api.post(`/api/agents/${id}/messages`, { data: { body: 'hi', clientId: 'c-1' } })],
		['amend', api.patch(`/api/agents/${id}`, { data: { name: 'Mine now' } })],
		['hooks', api.get(`/api/agents/${id}/hooks`)],
		['issue hook', api.post(`/api/agents/${id}/hooks`, { data: { givenTo: 'x' } })],
		['issue', api.post(`/api/agents/${id}/addresses`, { data: { givenTo: 'x' } })]
	] as const) {
		const response = await pending;
		expect(response.status(), label).toBe(404);
		expect((await response.json()).error.code, label).toBe('not_found');
	}
	// Rotation is retired for everyone (stage 7): the same 410 whoever asks, naming no agent.
	const rotate = await api.post(`/api/agents/${id}/hook`, { data: {} });
	expect(rotate.status()).toBe(410);
	expect((await rotate.json()).error.code).toBe('gone');

	// The owner still sees their agent, untouched by any of that.
	const profile = await (await page.request.get(`/api/agents/${id}`)).json();
	expect(profile.profile).toMatchObject({ name: 'Scout', version: 1 });

	for (const [label, pending] of [
		['profile', page.request.get(`/api/agents/${unborn}`)],
		['messages', page.request.get(`/api/agents/${unborn}/messages`)],
		// Signed, so the edge passes it on (stage 7 refuses an unsigned request 400 before any home).
		[
			'webhook',
			page.request.post(`/hooks/agents/${unborn}`, {
				headers: { 'x-webhook-signature': '00' },
				data: '{}'
			})
		]
	] as const) {
		expect((await pending).status(), label).toBe(404);
	}
	await page.goto(`/app/agents/${unborn}`);
	await expect(page.getByText('Agent not found.')).toBeVisible();
});

test('an organisation can birth five agents, and the sixth is refused plainly', async ({
	page
}) => {
	await signInFresh(page);
	const api = page.request;
	for (let n = 1; n <= 5; n++) {
		const born = await api.post('/api/agents', { data: { name: `Agent ${n}`, purpose: 'P' } });
		expect(born.status()).toBe(201);
	}

	const sixth = await api.post('/api/agents', { data: { name: 'Agent 6', purpose: 'P' } });
	expect(sixth.status()).toBe(403);
	expect((await sixth.json()).error).toMatchObject({
		code: 'agent_limit',
		message: 'An organisation can have at most 5 agents for now.'
	});
	expect((await (await api.get('/api/agents?limit=10')).json()).items).toHaveLength(5);
});

/** Signs a known address in on a fresh page, landing in the app. */
async function signInAs(page: Page, email: string): Promise<void> {
	await page.getByLabel('Email address').fill(email);
	await page.getByRole('button', { name: 'Send one-time code' }).click();
	await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
	await page.getByLabel('One-time code').fill(OTP);
	await page.getByRole('button', { name: 'Verify and continue' }).click();
}

test('a member who is not an admin can talk to an agent but not change it', async ({
	page,
	browser
}) => {
	await signInFresh(page);
	const api = page.request;
	const id: string = (
		await (await api.post('/api/agents', { data: { name: 'Scout', purpose: 'P' } })).json()
	).agent.id;
	const ownerAddress: string = (await (await api.get(`/api/agents/${id}/addresses`)).json())
		.items[0].id;

	// The admin invites Ana as a plain member, and she accepts.
	const ana = `${unique('ana')}@example.com`;
	await page.goto('/app/settings/organisation');
	await page.getByLabel('Email', { exact: true }).fill(ana);
	await page.getByLabel('Role', { exact: true }).selectOption('user');
	await page.getByRole('button', { name: 'Send invitation' }).click();
	const row = page.getByRole('row').filter({ hasText: ana });
	await expect(row).toBeVisible();
	const invitationId = await row.locator('input[name="invitationId"]').inputValue();

	const member = await (await browser.newContext()).newPage();
	await member.goto(`/invitations/${invitationId}`);
	await signInAs(member, ana);
	await member.getByRole('button', { name: 'Accept invitation' }).click();
	await expect(member).toHaveURL(/\/app$/);
	const as = member.request;

	// Talking and reading: any member.
	expect((await as.get(`/api/agents/${id}`)).status()).toBe(200);
	expect((await as.get(`/api/agents/${id}/inbox`)).status()).toBe(200);
	const sent = await as.post(`/api/agents/${id}/messages`, {
		data: { body: 'Hello from Ana', clientId: 'ana-1' }
	});
	expect(sent.ok()).toBe(true);

	// Changing it, its secret, or its addresses: an admin's.
	for (const [label, pending] of [
		['birth', as.post('/api/agents', { data: { name: 'Mine', purpose: 'P' } })],
		['amend', as.patch(`/api/agents/${id}`, { data: { name: 'Renamed' } })],
		['hook', as.get(`/api/agents/${id}/hook`)],
		['issue hook', as.post(`/api/agents/${id}/hooks`, { data: { givenTo: 'x' } })],
		['issue', as.post(`/api/agents/${id}/addresses`, { data: { givenTo: 'x' } })],
		['revoke', as.delete(`/api/agents/${id}/addresses/${ownerAddress}`)]
	] as const) {
		const response = await pending;
		expect(response.status(), label).toBe(403);
		expect((await response.json()).error, label).toMatchObject({
			code: 'forbidden',
			message: 'Only an organisation admin can do that.'
		});
	}

	// Rotation is retired (stage 7): 410 for her as for an admin.
	expect((await as.post(`/api/agents/${id}/hook`, { data: {} })).status()).toBe(410);

	// Her pages offer none of it.
	await member.goto(`/app/agents/${id}`);
	await expect(member.getByTestId('hook-admin-only')).toBeVisible();
	await expect(member.getByRole('button', { name: 'Give out an address' })).toHaveCount(0);
	await expect(member.getByRole('button', { name: 'Revoke' })).toHaveCount(0);
	await member.goto('/app/agents');
	await expect(member.getByRole('button', { name: 'Birth agent' })).toHaveCount(0);

	// The admin still can.
	expect((await api.patch(`/api/agents/${id}`, { data: { name: 'Scout II' } })).status()).toBe(200);
});

// Stage 6: birth is idempotent by `clientId`. See features/agents/stage6/docs/E2E.md, "Retried birth".

test('a birth retried with the same clientId is the same agent; a changed one is a conflict', async ({
	page
}) => {
	await signInFresh(page);
	const api = page.request;
	const clientId = crypto.randomUUID();
	const body = { name: 'Scout', purpose: 'Find gardening forums', clientId };

	const first = await api.post('/api/agents', { data: body });
	expect(first.status()).toBe(201);
	const born = await first.json();

	// The response was lost; the client sends the same request again.
	const retried = await api.post('/api/agents', { data: body });
	expect(retried.status()).toBe(201);
	const again = await retried.json();
	expect(again.agent).toEqual(born.agent);
	expect(again.ownerAddress).toEqual(born.ownerAddress);
	expect(again.receipt.id).toBe(born.receipt.id);
	expect((await (await api.get('/api/agents?limit=10')).json()).items).toHaveLength(1);

	// The same key with a different body is not a retry.
	const changed = await api.post('/api/agents', { data: { ...body, name: 'Ranger' } });
	expect(changed.status()).toBe(409);
	expect((await changed.json()).error.code).toBe('conflict');

	// At the cap, because the fifth birth succeeded, retrying it still answers with that agent.
	let fifth: { request: typeof body; id: string } | null = null;
	for (let n = 2; n <= 5; n++) {
		const request = { name: `Agent ${n}`, purpose: 'P', clientId: crypto.randomUUID() };
		const response = await api.post('/api/agents', { data: request });
		expect(response.status()).toBe(201);
		fifth = { request, id: (await response.json()).agent.id };
	}
	const retryAtCap = await api.post('/api/agents', { data: fifth!.request });
	expect(retryAtCap.status()).toBe(201);
	expect((await retryAtCap.json()).agent.id).toBe(fifth!.id);
	expect((await (await api.get('/api/agents?limit=10')).json()).items).toHaveLength(5);
});
