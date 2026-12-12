// Agents stage 6: one accountable action. An owner's chat message goes through the turns Queue to
// the model (the fake model here: no key, not production), which proposes one action. The home
// records it, authority is checked again, and the place does it once, however often it is retried.
// The owner follows the instruction to the place's receipt through one action id. See
// features/agents/stage6/docs/E2E.md for the journeys and what each one proves.
//
// Turns are asynchronous: each test sends a message, then polls the messages API (or waits for the
// chat to show the reply), never a fixed sleep.

import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';

/** `DEV_OTP` fixes the code in the e2e environment (see `preview:e2e`). */
const OTP = '111111';
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** A turn goes through the Queue; give each one room under a parallel run. */
const turnTimeout = 45_000;

test.describe.configure({ timeout: 180_000 });

function unique(prefix: string): string {
	return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

/** Signs `email` in on a page already showing the sign-in form. */
async function signInAs(page: Page, email: string): Promise<void> {
	await page.getByLabel('Email address').fill(email);
	await page.getByRole('button', { name: 'Send one-time code' }).click();
	await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
	await page.getByLabel('One-time code').fill(OTP);
	await page.getByRole('button', { name: 'Verify and continue' }).click();
}

async function signInFresh(page: Page): Promise<void> {
	await page.goto('/login');
	await signInAs(page, `${unique('owner')}@example.com`);
	await expect(page).toHaveURL(/\/app$/);
}

/** Births an agent and returns its id (ADR 0007). */
async function birth(api: APIRequestContext, name = 'Scout'): Promise<string> {
	const born = await api.post('/api/agents', {
		data: { name, purpose: 'Find gardening forums', clientId: crypto.randomUUID() }
	});
	expect(born.status()).toBe(201);
	return (await born.json()).agent.id;
}

interface WireMessage {
	id: string;
	author: string;
	body: string;
	status: string;
	reason: string | null;
	causeId: string | null;
	cursor: string;
}

interface WireReceipt {
	id: string;
	verb: string;
	actor: string;
	target: string;
	result: string;
	actionId: string | null;
	causeId: string | null;
	depth: number;
}

/** Sends a chat message and returns it with its receipt. */
async function instruct(
	api: APIRequestContext,
	agentId: string,
	body: string,
	clientId: string = crypto.randomUUID()
): Promise<{ message: WireMessage; receipt: WireReceipt }> {
	const sent = await api.post(`/api/agents/${agentId}/messages`, { data: { body, clientId } });
	expect(sent.status()).toBe(202);
	return sent.json();
}

async function messages(api: APIRequestContext, agentId: string): Promise<WireMessage[]> {
	return (await (await api.get(`/api/agents/${agentId}/messages?limit=200`)).json()).items;
}

/** The agent's replies to one message. */
async function repliesTo(
	api: APIRequestContext,
	agentId: string,
	messageId: string
): Promise<WireMessage[]> {
	return (await messages(api, agentId)).filter(
		(item) => item.author === `agent:${agentId}` && item.causeId === messageId
	);
}

/** Waits for a message to settle (answered, refused, or failed) and returns it. */
async function settled(
	api: APIRequestContext,
	agentId: string,
	messageId: string
): Promise<WireMessage> {
	let found: WireMessage | undefined;
	await expect
		.poll(
			async () => {
				found = (await messages(api, agentId)).find((item) => item.id === messageId);
				return found?.status;
			},
			{ timeout: turnTimeout }
		)
		.toMatch(/^(answered|refused|failed)$/);
	return found!;
}

/** Sends an instruction, waits for its turn, and returns the message and the agent's reply. */
async function ask(
	api: APIRequestContext,
	agentId: string,
	body: string
): Promise<{ message: WireMessage; receipt: WireReceipt; reply: WireMessage }> {
	const { message, receipt } = await instruct(api, agentId, body);
	expect(await settled(api, agentId, message.id)).toMatchObject({ status: 'answered' });
	const [reply] = await repliesTo(api, agentId, message.id);
	expect(reply).toBeDefined();
	return { message, receipt, reply };
}

async function trail(api: APIRequestContext, agentId: string): Promise<WireReceipt[]> {
	return (await (await api.get(`/api/agents/${agentId}/trail?limit=200`)).json()).items;
}

async function placeReceipts(api: APIRequestContext, placeId: string): Promise<WireReceipt[]> {
	const response = await api.get(`/api/places/${placeId}/receipts`);
	expect(response.status()).toBe(200);
	return (await response.json()).items;
}

/** The place id a reply names (`place:<id>`). */
function placeIn(text: string): string {
	const found = new RegExp(`place:(${uuid})`).exec(text);
	expect(found, text).not.toBeNull();
	return found![1];
}

/** Asks the agent for an organisation forum and returns its place id. */
async function makeForum(api: APIRequestContext, agentId: string, title: string): Promise<string> {
	const { reply } = await ask(api, agentId, `Create a forum called ${title}`);
	expect(reply.body).toContain(`Created the forum ${title}`);
	return placeIn(reply.body);
}

/** The admin invites a plain member, who accepts in her own browser. Returns her page. */
async function inviteMember(
	admin: Page,
	browser: Browser
): Promise<{ member: Page; email: string }> {
	const email = `${unique('ana')}@example.com`;
	await admin.goto('/app/settings/organisation');
	await admin.getByLabel('Email', { exact: true }).fill(email);
	await admin.getByLabel('Role', { exact: true }).selectOption('user');
	await admin.getByRole('button', { name: 'Send invitation' }).click();
	const row = admin.getByRole('row').filter({ hasText: email });
	await expect(row).toBeVisible();
	const invitationId = await row.locator('input[name="invitationId"]').inputValue();

	const member = await (await browser.newContext()).newPage();
	await member.goto(`/invitations/${invitationId}`);
	await signInAs(member, email);
	await member.getByRole('button', { name: 'Accept invitation' }).click();
	await expect(member).toHaveURL(/\/app$/);
	return { member, email };
}

/** The pending approval for one action summary, as any member reads it. */
async function pendingApproval(
	api: APIRequestContext,
	agentId: string,
	summary: string
): Promise<{ id: string; reason: string; action: { id: string; initiator: string } }> {
	const listed = await api.get(`/api/agents/${agentId}/approvals?status=pending`);
	expect(listed.status()).toBe(200);
	const found = (await listed.json()).items.find(
		(item: { action: { summary: string } }) => item.action.summary === summary
	);
	expect(found, summary).toBeDefined();
	return found;
}

test('an owner asks in chat, the agent creates the forum, and the trail leads to it', async ({
	page
}) => {
	await signInFresh(page);
	const api = page.request;
	const agentId = await birth(api);

	// In the console: the instruction, then Scout's reply naming the forum, with no reload.
	await page.goto(`/app/agents/${agentId}`);
	await page.evaluate(() => {
		(window as unknown as { __alive?: boolean }).__alive = true;
	});
	await page
		.getByPlaceholder(`Message agent:${agentId}`)
		.fill('Create a forum called Allotment Swap');
	await page.getByRole('button', { name: 'Send' }).click();
	const chat = page.getByTestId('chat-message');
	await expect(chat).toHaveCount(2, { timeout: turnTimeout });
	await expect(chat.nth(0).getByTestId('chat-status')).toHaveText('answered');
	await expect(chat.nth(1).getByTestId('chat-body')).toContainText(
		'Created the forum Allotment Swap (place:'
	);
	expect(await page.evaluate(() => (window as unknown as { __alive?: boolean }).__alive)).toBe(
		true
	);
	const placeId = placeIn((await chat.nth(1).getByTestId('chat-body').textContent()) ?? '');

	// The place: organisation-visible, labelled from its title, made by the agent.
	const described = await api.get(`/api/places/${placeId}`);
	expect(described.status()).toBe(200);
	expect(await described.json()).toMatchObject({
		address: `place:${placeId}`,
		placeId,
		title: 'Allotment Swap',
		slug: 'allotment-swap',
		visibility: 'organisation'
	});

	// Traceable: the agent's `create` is caused by the owner's message and carries the action id;
	// the place's own `create` carries the same id.
	const [instruction] = (await messages(api, agentId)).filter((item) =>
		item.author.startsWith('user:')
	);
	const receipts = await trail(api, agentId);
	const asked = receipts.find(
		(receipt) =>
			receipt.verb === 'post' && receipt.target === `agent:${agentId}/message/${instruction.id}`
	)!;
	const created = receipts.find(
		(receipt) => receipt.verb === 'create' && receipt.target === `place:${placeId}`
	);
	expect(created).toMatchObject({
		actor: `agent:${agentId}`,
		causeId: asked.id,
		depth: 1,
		result: 'ok',
		actionId: expect.any(String)
	});
	const atPlace = (await placeReceipts(api, placeId)).filter(
		(receipt) => receipt.verb === 'create'
	);
	expect(atPlace).toEqual([
		expect.objectContaining({
			actor: `agent:${agentId}`,
			target: `place:${placeId}`,
			actionId: created!.actionId
		})
	]);

	// In the trail, the row shows the action id and links to the forum.
	await page.goto(`/app/agents/${agentId}`);
	const row = page
		.getByTestId('receipt')
		.filter({ has: page.getByTestId('receipt-target').getByText(`place:${placeId}`) });
	await expect(row.getByTestId('receipt-verb')).toHaveText('create');
	await expect(row.getByTestId('receipt-action')).toContainText(created!.actionId!);
	await row.getByRole('link', { name: `place:${placeId}` }).click();
	await expect(page).toHaveURL(new RegExp(`/app/places/${placeId}$`));
	await expect(page.getByRole('heading', { name: 'Allotment Swap' })).toBeVisible();
	await page.locator('summary', { hasText: 'Receipts' }).click();
	await expect(page.getByTestId('receipt').getByTestId('receipt-action')).toContainText(
		created!.actionId!
	);

	// A plain question gets a reply and no action.
	const actionsBefore = receipts.filter((receipt) => receipt.actionId).length;
	const { reply } = await ask(api, agentId, 'What can you do?');
	expect(reply.body).toContain('What can you do?');
	expect((await trail(api, agentId)).filter((receipt) => receipt.actionId)).toHaveLength(
		actionsBefore
	);
});

test('a retried message acts once; a deliberate second one acts again', async ({ page }) => {
	await signInFresh(page);
	const api = page.request;
	const agentId = await birth(api);
	const placeId = await makeForum(api, agentId, 'Allotment Swap');

	// A client retry: the same clientId is the same message, so one turn and one post.
	const clientId = crypto.randomUUID();
	const first = await instruct(api, agentId, 'Post "Welcome!" in Allotment Swap', clientId);
	const retried = await instruct(api, agentId, 'Post "Welcome!" in Allotment Swap', clientId);
	expect(retried.message.id).toBe(first.message.id);
	expect(retried.receipt.id).toBe(first.receipt.id);
	expect(await settled(api, agentId, first.message.id)).toMatchObject({ status: 'answered' });

	// The same words again with a new clientId are a deliberate second action.
	const { reply } = await ask(api, agentId, 'Post "Welcome!" in Allotment Swap');
	expect(reply.body).toContain(`Posted (place:${placeId}/post/`);

	const sent = (await messages(api, agentId)).filter(
		(item) => item.author.startsWith('user:') && item.body === 'Post "Welcome!" in Allotment Swap'
	);
	expect(sent).toHaveLength(2);

	const posts = (await placeReceipts(api, placeId)).filter((receipt) => receipt.verb === 'post');
	expect(posts).toHaveLength(2);
	expect(new Set(posts.map((receipt) => receipt.actionId)).size).toBe(2);
	expect((await (await api.get(`/api/places/${placeId}`)).json()).counts.posts).toBe(2);

	const posted = (await trail(api, agentId)).filter(
		(receipt) => receipt.verb === 'post' && receipt.actionId
	);
	expect(posted).toHaveLength(2);
	expect(posted.map((receipt) => receipt.actionId).sort()).toEqual(
		posts.map((receipt) => receipt.actionId).sort()
	);
});

test('a public forum waits for an admin; a member sees it but cannot decide', async ({
	page,
	browser
}) => {
	await signInFresh(page);
	const admin = page.request;
	const agentId = await birth(admin);
	const { member } = await inviteMember(page, browser);
	const ana = member.request;

	// Ana asks; Scout says an admin must approve it, and nothing exists yet.
	const asked = await ask(ana, agentId, 'Create a public forum called Seed Library');
	expect(asked.reply.body).toContain('needs an admin to approve this first');
	const approval = await pendingApproval(ana, agentId, 'Create the public forum Seed Library');
	expect(approval.reason).toBe('public');
	expect(approval.action.initiator).toBe(asked.message.author);

	// Ana sees it in the agent's activity, with no buttons, and the API refuses her.
	await member.goto(`/app/agents/${agentId}`);
	const herView = member.getByTestId('approval');
	await expect(herView).toHaveCount(1);
	await expect(herView.getByTestId('approval-summary')).toHaveText(
		'Create the public forum Seed Library'
	);
	await expect(herView.getByTestId('approval-reason')).toContainText('public');
	await expect(herView).toContainText(asked.message.author);
	await expect(member.getByRole('button', { name: /^Grant: / })).toHaveCount(0);
	await expect(member.getByRole('button', { name: /^Revoke: / })).toHaveCount(0);
	const refused = await ana.post(`/api/agents/${agentId}/approvals/${approval.id}`, {
		data: { decision: 'grant' }
	});
	expect(refused.status()).toBe(403);
	expect((await refused.json()).error.code).toBe('forbidden');

	// The admin grants it from the page.
	await page.goto(`/app/agents/${agentId}`);
	await page.evaluate(() => {
		(window as unknown as { __alive?: boolean }).__alive = true;
	});
	await page.getByRole('button', { name: 'Grant: Create the public forum Seed Library' }).click();
	await expect(page.getByTestId('approvals').getByRole('status')).toContainText('Granted.');
	await expect(page.getByTestId('approval')).toHaveCount(0);
	expect(await page.evaluate(() => (window as unknown as { __alive?: boolean }).__alive)).toBe(
		true
	);

	// Scout follows up, and the forum is in the public directory.
	let followUp: WireMessage | undefined;
	await expect
		.poll(
			async () => {
				followUp = (await repliesTo(admin, agentId, asked.message.id)).find((reply) =>
					reply.body.includes('Created the forum Seed Library')
				);
				return Boolean(followUp);
			},
			{ timeout: turnTimeout }
		)
		.toBe(true);
	const placeId = placeIn(followUp!.body);
	const directory = (await (await admin.get('/api/places?limit=100')).json()).items;
	expect(directory).toEqual(
		expect.arrayContaining([
			expect.objectContaining({
				placeId,
				title: 'Seed Library',
				visibility: 'public',
				createdBy: `agent:${agentId}`
			})
		])
	);

	// The trail: the grant by the admin, caused by the instruction; then the create, caused by it.
	const receipts = await trail(admin, agentId);
	const grant = receipts.find(
		(receipt) => receipt.verb === 'grant' && receipt.actionId === approval.action.id
	);
	expect(grant).toMatchObject({
		causeId: asked.receipt.id,
		actor: expect.stringMatching(/^user:/)
	});
	expect(
		receipts.find((receipt) => receipt.verb === 'create' && receipt.target === `place:${placeId}`)
	).toMatchObject({ causeId: grant!.id, actionId: approval.action.id });

	// Resolved twice: the same decision answers the same; the other is a conflict.
	const again = await admin.post(`/api/agents/${agentId}/approvals/${approval.id}`, {
		data: { decision: 'grant' }
	});
	expect(again.status()).toBe(200);
	expect((await again.json()).approval).toMatchObject({ id: approval.id, status: 'granted' });
	const reversed = await admin.post(`/api/agents/${agentId}/approvals/${approval.id}`, {
		data: { decision: 'revoke' }
	});
	expect(reversed.status()).toBe(409);
	expect((await reversed.json()).error.code).toBe('conflict');

	// A second public forum, which the admin declines.
	await ask(ana, agentId, 'Create a public forum called Tool Library');
	const declined = await pendingApproval(ana, agentId, 'Create the public forum Tool Library');
	await page.goto(`/app/agents/${agentId}`);
	await page.getByRole('button', { name: 'Revoke: Create the public forum Tool Library' }).click();
	await expect(page.getByTestId('approvals').getByRole('status')).toContainText('Declined.');

	const revoke = (await trail(admin, agentId)).find(
		(receipt) => receipt.verb === 'revoke' && receipt.actionId === declined.action.id
	);
	expect(revoke).toBeDefined();
	const revoked = await admin.post(`/api/agents/${agentId}/approvals/${declined.id}`, {
		data: { decision: 'revoke' }
	});
	expect(await revoked.json()).toMatchObject({
		approval: { status: 'revoked' },
		// The wire carries the reason's code; its words are "An admin declined this.".
		action: { status: 'refused', reason: 'approval_revoked' }
	});
	const listed = (await (await admin.get('/api/places?limit=100')).json()).items;
	expect(
		listed.filter(
			(place: { title: string; createdBy: string }) =>
				place.title === 'Tool Library' && place.createdBy === `agent:${agentId}`
		)
	).toHaveLength(0);
});

test('an action whose initiator left before the grant is refused', async ({ page, browser }) => {
	await signInFresh(page);
	const admin = page.request;
	const agentId = await birth(admin);
	const { member, email } = await inviteMember(page, browser);

	const asked = await ask(member.request, agentId, 'Create a public forum called Bulb Swap');
	const approval = await pendingApproval(admin, agentId, 'Create the public forum Bulb Swap');

	// The admin removes Ana, then grants.
	await page.goto('/app/settings/organisation');
	await page
		.getByRole('row')
		.filter({ hasText: email })
		.getByRole('button', { name: 'Remove' })
		.click();
	await expect(page.getByRole('row').filter({ hasText: email })).toHaveCount(0);
	const granted = await admin.post(`/api/agents/${agentId}/approvals/${approval.id}`, {
		data: { decision: 'grant' }
	});
	expect(granted.status()).toBe(200);

	const why = 'The person who asked is no longer a member of this organisation.';
	await expect
		.poll(
			async () =>
				(await repliesTo(admin, agentId, asked.message.id)).some((reply) =>
					reply.body.includes(why)
				),
			{ timeout: turnTimeout }
		)
		.toBe(true);
	const completion = (await trail(admin, agentId)).filter(
		(receipt) => receipt.actionId === approval.action.id && receipt.verb !== 'grant'
	);
	expect(completion).toEqual([expect.objectContaining({ result: 'refused' })]);
	expect((await admin.get('/api/places/bulb-swap')).status()).toBe(404);
});

test('a second agent asked for the same forum finds it and reuses it', async ({ page }) => {
	await signInFresh(page);
	const api = page.request;
	const scout = await birth(api, 'Scout');
	const placeId = await makeForum(api, scout, 'Allotment Swap');
	const before = await placeReceipts(api, placeId);

	const ranger = await birth(api, 'Ranger');
	const { reply } = await ask(api, ranger, 'Create a forum called Allotment Swap');
	expect(reply.body).toBe(
		`The forum Allotment Swap already exists (place:${placeId}), so I'll use it.`
	);

	// Still one place with that label, and the place wrote nothing.
	const byLabel = await api.get('/api/places/allotment-swap');
	expect((await byLabel.json()).placeId).toBe(placeId);
	expect(await placeReceipts(api, placeId)).toEqual(before);

	const found = (await trail(api, ranger)).filter((receipt) => receipt.actionId);
	expect(found).toEqual([
		expect.objectContaining({
			verb: 'find',
			target: `place:${placeId}`,
			actor: `agent:${ranger}`
		})
	]);
});

test("an outsider sees nothing of an organisation's forum", async ({ page, browser }) => {
	await signInFresh(page);
	const agentId = await birth(page.request);
	// A label of its own: a label link also answers with a public place of the same label elsewhere,
	// and the local database outlives a run.
	const suffix = crypto.randomUUID().slice(0, 8);
	const label = `allotment-swap-${suffix}`;
	const placeId = await makeForum(page.request, agentId, `Allotment Swap ${suffix}`);
	expect((await (await page.request.get(`/api/places/${placeId}`)).json()).slug).toBe(label);

	const outsider = await (await browser.newContext()).newPage();
	await signInFresh(outsider);
	const signedOut = await (await browser.newContext()).newPage();
	const never = crypto.randomUUID();

	for (const path of [`/app/places/${placeId}`, `/app/places/${label}`]) {
		expect((await outsider.goto(path))?.status(), path).toBe(404);
	}
	for (const path of [
		`/api/places/${placeId}`,
		`/api/places/${label}`,
		`/api/places/${placeId}/receipts`
	]) {
		for (const reader of [outsider, signedOut]) {
			const response = await reader.request.get(path);
			expect(response.status(), path).toBe(404);
			const nowhere = path.replace(placeId, never).replace(label, never);
			expect(await response.json()).toEqual(await (await reader.request.get(nowhere)).json());
		}
	}
	const listed = (await (await outsider.request.get('/api/places?limit=100')).json()).items;
	expect(listed.map((place: { placeId: string }) => place.placeId)).not.toContain(placeId);
});

test("an agent cannot post into another organisation's public forum by id", async ({
	page,
	browser
}) => {
	// Another organisation runs a public forum, approved by its own admin.
	const other = await (await browser.newContext()).newPage();
	await signInFresh(other);
	const theirAgent = await birth(other.request, 'Keeper');
	const title = `Seed Swap ${crypto.randomUUID().slice(0, 8)}`;
	await ask(other.request, theirAgent, `Create a public forum called ${title}`);
	const approval = await pendingApproval(
		other.request,
		theirAgent,
		`Create the public forum ${title}`
	);
	const granted = await other.request.post(`/api/agents/${theirAgent}/approvals/${approval.id}`, {
		data: { decision: 'grant' }
	});
	expect(granted.status()).toBe(200);
	let theirPlace = '';
	await expect
		.poll(
			async () => {
				const listed = await other.request.get(`/api/agents/${theirAgent}/trail?limit=200`);
				const created = (await listed.json()).items.find(
					(receipt: WireReceipt) => receipt.verb === 'create' && receipt.actionId
				);
				theirPlace = created?.target?.replace('place:', '') ?? '';
				return theirPlace;
			},
			{ timeout: turnTimeout }
		)
		.not.toBe('');
	const before = await placeReceipts(other.request, theirPlace);

	// Our owner names that forum by id: the agent treats it as no place here, and nothing is posted.
	await signInFresh(page);
	const ours = await birth(page.request);
	const { message } = await instruct(page.request, ours, `Post "hello" in place:${theirPlace}`);
	expect(await settled(page.request, ours, message.id)).toMatchObject({ status: 'refused' });
	const refusal = (await trail(page.request, ours)).filter((receipt) => receipt.actionId);
	expect(refusal.every((receipt) => receipt.target !== `place:${theirPlace}`)).toBe(true);
	expect(await placeReceipts(other.request, theirPlace)).toEqual(before);
});

test('a zero budget refuses the turn, and nothing acts', async ({ page }) => {
	await signInFresh(page);
	const api = page.request;
	const agentId = await birth(api);
	const saved = await api.put(`/api/thinking/agents/${agentId}/settings`, {
		data: { dailyBudgetMicroUsd: 0, routes: [] }
	});
	expect(saved.status()).toBe(200);

	const { message } = await instruct(api, agentId, 'Create a forum called Pea Swap');
	expect(await settled(api, agentId, message.id)).toMatchObject({
		status: 'refused',
		reason: "This agent's daily model budget is used."
	});

	const usage = await (await api.get(`/api/thinking/agents/${agentId}/usage`)).json();
	expect(
		usage.recent.filter((record: { outcome: string }) => record.outcome !== 'refused')
	).toEqual([]);
	expect(usage.budget.spentTodayMicroUsd).toBe(0);
	expect((await trail(api, agentId)).filter((receipt) => receipt.actionId)).toEqual([]);
	expect((await api.get('/api/places/pea-swap')).status()).toBe(404);
});
