// Models stage 1: an agent's models come from its key's provider. Runs against the E2E-only model
// providers `test-models-a` and `test-models-b` (APP_ENV=test), whose fixed lists and deterministic
// answers are steered by the API key: `drop:<id>` leaves a model out, `fail-list` makes the list
// fail. Each answer names the model that gave it: `<name> (<id>) answered: "<last user message>"`.
// See features/models/stage1/docs/E2E.md for the scenarios.

import { expect, test, type Browser, type Page } from '@playwright/test';

/** `DEV_OTP` fixes the code in the e2e environment (see `preview:e2e`). */
const OTP = '111111';

const narrow = { width: 390, height: 844 };
const desktop = { width: 1280, height: 800 };

interface Model {
	readonly id: string;
	readonly name: string;
}

// Test models A: two makers' text models, one without structured output, one free, and an
// image-only model the list returns but no owner can pick.
const sonnet: Model = { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5' };
const haiku: Model = { id: 'anthropic/claude-haiku-5.5', name: 'Claude Haiku 5.5' };
const flash: Model = { id: 'google/gemini-3.8-flash', name: 'Gemini 3.8 Flash' };
const opus41: Model = { id: 'anthropic/claude-opus-4.1', name: 'Claude Opus 4.1' };
const museFree: Model = { id: 'meta/muse-ember-1.1:free', name: 'Muse Ember 1.1 (free)' };
const imageOnly = 'google/gemini-nano-banana-3';
const listA = [sonnet, haiku, flash, opus41, museFree];
// Test models B: none of A's.
const listB = ['openai/gpt-5.4-mini', 'openai/gpt-6.2-sol', 'x-ai/grok-4.7', 'meta/muse-ember'];

const tasks = ['reply', 'plan', 'summarise', 'classify', 'reason', 'extract'] as const;
const unreadable = "The model provider's list could not be read just now.";

function uniqueEmail(prefix: string): string {
	return `${prefix}-${crypto.randomUUID().slice(0, 8)}@example.com`;
}

async function signIn(page: Page, email: string): Promise<void> {
	await page.getByLabel('Email address').fill(email);
	await page.getByRole('button', { name: 'Send one-time code' }).click();
	await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
	await page.getByLabel('One-time code').fill(OTP);
	await page.getByRole('button', { name: 'Verify and continue' }).click();
}

async function signInFresh(page: Page): Promise<void> {
	await page.goto('/login');
	await signIn(page, uniqueEmail('owner'));
	await expect(page).toHaveURL(/\/app$/);
}

/** Births Scout and returns its id (ADR 0007). */
async function birth(page: Page): Promise<string> {
	const born = await page.request.post('/api/agents', {
		data: { name: 'Scout', purpose: 'Tests models.' }
	});
	expect(born.status()).toBe(201);
	return (await born.json()).agent.id;
}

/** Connects a test model provider on the Integrations page, as an owner would. */
async function connect(
	page: Page,
	provider: 'test-models-a' | 'test-models-b',
	name: string,
	apiKey: string
): Promise<void> {
	await page.goto('/app/integrations');
	const form = page
		.locator('form')
		.filter({ has: page.locator(`input[name="providerId"][value="${provider}"]`) });
	await form.getByLabel('Name this connection').fill(name);
	await form.getByLabel('apiKey').fill(apiKey);
	await form.getByRole('button', { name: 'Connect' }).click();
	await expect(notice(page)).toContainText(`Connected ${name}.`);
}

/** Replaces a connection's key on the Integrations page: how an E2E run steers the provider. */
async function reconnect(page: Page, name: string, apiKey: string): Promise<void> {
	await page.goto('/app/integrations');
	const card = page
		.getByText(name, { exact: true })
		.locator('xpath=ancestor::div[contains(@class, "rounded-xl")][1]');
	await card.getByText('Replace credentials').click();
	await card.getByLabel('apiKey').fill(apiKey);
	await card.getByRole('button', { name: 'Save credentials' }).click();
	await expect(notice(page)).toContainText(`Reconnected ${name}.`);
}

async function openThinking(page: Page, agentId: string): Promise<void> {
	await page.goto(`/app/agents/${agentId}/thinking`);
	await expect(page.getByLabel('Loading models')).toHaveCount(0);
	await expect(page.getByTestId('models-card')).toBeVisible();
}

/** Chooses one of the organisation's keys for the agent on its Thinking page. */
async function chooseKey(page: Page, agentId: string, label: string): Promise<void> {
	await openThinking(page, agentId);
	await page.getByLabel('Key for this agent').selectOption({ label });
	await page.getByRole('button', { name: 'Use this key' }).click();
	await expect(notice(page)).toContainText(`Scout now thinks on ${label}.`);
}

/** The models a task's route shows, in order. */
function routeOf(page: Page, task: string): Promise<(string | null)[]> {
	return page
		.getByTestId(`route-${task}`)
		.locator('li')
		.evaluateAll((items) => items.map((item) => item.getAttribute('data-model')));
}

/**
 * Makes a task's route exactly `wanted`, in order, with the route editor: add what is missing from
 * the picker, remove the rest, then move each into place. Not saved.
 */
async function editRoute(page: Page, task: string, wanted: readonly Model[]): Promise<void> {
	const route = page.locator(`[data-route="${task}"]`);
	const ids = wanted.map((model) => model.id);
	const removeOne = async (id: string | null) =>
		route
			.locator(`li[data-model="${id}"]`)
			.getByRole('button', { name: /^Remove / })
			.click();

	for (const model of wanted) {
		const current = await routeOf(page, task);
		if (current.includes(model.id)) continue;
		if (current.length >= 4) await removeOne(current.find((id) => !ids.includes(id ?? '')) ?? null);
		await page.getByTestId(`add-model-${task}`).click();
		const picker = page.getByTestId('model-picker');
		await picker.getByRole('button', { name: `Add ${model.name}`, exact: true }).click();
		await expect(picker).toBeHidden();
	}
	for (const id of await routeOf(page, task)) {
		if (!ids.includes(id ?? '')) await removeOne(id);
	}
	for (const [index, id] of ids.entries()) {
		while ((await routeOf(page, task)).indexOf(id) > index) {
			await route
				.locator(`li[data-model="${id}"]`)
				.getByRole('button', { name: /^Move .* up$/ })
				.click();
		}
	}
	await expect.poll(() => routeOf(page, task)).toEqual(ids);
}

async function saveSettings(page: Page): Promise<void> {
	await page.getByRole('button', { name: 'Save', exact: true }).click();
}

/** Chooses a route through the API, where the scenario is not about choosing. */
async function setRoutes(
	page: Page,
	agentId: string,
	routes: { task: string; models: string[] }[]
): Promise<void> {
	const saved = await page.request.put(`/api/thinking/agents/${agentId}/settings`, {
		data: { dailyBudgetMicroUsd: 1_000_000, routes }
	});
	expect(saved.status(), await saved.text()).toBe(200);
}

/**
 * Sends a chat message on the agent's page and waits for the agent's `count`th reply (or the
 * message's refusal). Returns the message's element and the reply's.
 */
async function say(page: Page, agentId: string, body: string, count: number) {
	await page.goto(`/app/agents/${agentId}`);
	await page.getByPlaceholder(`Message agent:${agentId}`).fill(body);
	await page.getByRole('button', { name: 'Send', exact: true }).click();
	const sent = page
		.getByTestId('chat-message')
		.filter({ has: page.getByTestId('chat-body').getByText(body, { exact: true }) });
	await expect(sent.getByTestId('chat-status')).toHaveText(/answered|refused/, {
		timeout: 30_000
	});
	const replies = page.locator('[data-testid="chat-message"][data-author="agent"]');
	return { sent, reply: replies.nth(count - 1), replies };
}

async function answeredBy(page: Page, agentId: string, body: string, count: number, id: string) {
	const { sent, reply, replies } = await say(page, agentId, body, count);
	await expect(sent.getByTestId('chat-status')).toHaveText('answered');
	await expect(replies).toHaveCount(count);
	await expect(reply.getByTestId('chat-body')).toContainText(`(${id}) answered:`);
}

/** The page's message after a form: the one status with words, not a button's spinner. */
function notice(page: Page) {
	return page.getByRole('status').filter({ hasText: /\w/ });
}

/** An isolated browser context, so each participant is a different session. */
async function newSession(browser: Browser): Promise<Page> {
	return (await browser.newContext()).newPage();
}

// 1. No key is unmissable (definition of done 4), at a phone's width and a desktop's.
for (const [width, viewport] of [
	['narrow', narrow],
	['desktop', desktop]
] as const) {
	test.describe(`at ${width} width`, () => {
		test.use({ viewport });

		test('an agent without a model key says so until its key is chosen', async ({ page }) => {
			await signInFresh(page);
			const scout = await birth(page);

			// Nothing connected: the banner sends the owner to Integrations.
			await page.goto(`/app/agents/${scout}`);
			const banner = page.getByTestId('model-key-banner');
			await expect(banner).toContainText("Scout can't think yet:");
			await expect(banner.getByRole('link', { name: 'Connect a model provider' })).toHaveAttribute(
				'href',
				'/app/integrations'
			);
			await expect(page.getByTestId('models-link-warning')).toBeVisible();
			await expect(banner).toBeInViewport();

			// A provider connected but not chosen: the banner sends the owner to Scout's Thinking page.
			await connect(page, 'test-models-a', 'Models A', 'test-key');
			await page.goto(`/app/agents/${scout}`);
			await expect(banner).toContainText("Scout can't think yet: choose a model key");
			await banner.getByRole('link', { name: 'choose a model key' }).click();
			await expect(page).toHaveURL(new RegExp(`/app/agents/${scout}/thinking$`));
			await expect(page.getByTestId('models-card-warning')).toBeVisible();

			// Chosen: banner and warnings are gone the next time each page loads.
			await chooseKey(page, scout, 'Models A');
			await page.reload();
			await expect(page.getByTestId('key-status')).toContainText('Models A.');
			await expect(page.getByTestId('models-card-warning')).toHaveCount(0);
			await page.goto(`/app/agents/${scout}`);
			await expect(page.getByRole('heading', { name: 'Scout', level: 1 })).toBeVisible();
			await expect(page.getByRole('link', { name: /Models and budget/ })).toBeVisible();
			await expect(page.getByTestId('model-key-banner')).toHaveCount(0);
			await expect(page.getByTestId('models-link-warning')).toHaveCount(0);
		});
	});
}

// 2. The list comes from the provider (definitions of done 1 and 2), at a phone's width.
test.describe('at narrow width', () => {
	test.use({ viewport: narrow });

	test("the picker shows the provider's text models by tier, with prices and badges, and finds by name", async ({
		page
	}) => {
		await signInFresh(page);
		const scout = await birth(page);
		await connect(page, 'test-models-a', 'Models A', 'test-key');
		await chooseKey(page, scout, 'Models A');

		await expect(page.getByTestId('model-list-status')).toContainText(
			`${listA.length} models listed by test-models-a, refreshed`
		);
		await page.getByTestId('add-model-reply').click();
		const picker = page.getByTestId('model-picker');
		await expect(picker).toBeInViewport();
		const options = picker.getByTestId('model-option');
		await expect(options).toHaveCount(listA.length);
		expect(
			(
				await options.evaluateAll((items) => items.map((item) => item.getAttribute('data-model')))
			).sort()
		).toEqual(listA.map((model) => model.id).sort());
		await expect(picker.locator(`[data-model="${imageOnly}"]`)).toHaveCount(0);

		// Grouped by tier, on price in: economy up to $1, standard up to $3, flagship above.
		const tier = (name: string) =>
			picker
				.locator(`[data-tier="${name}"] [data-testid="model-option"]`)
				.evaluateAll((items) => items.map((item) => item.getAttribute('data-model')));
		expect((await tier('economy')).sort()).toEqual([flash.id, haiku.id, museFree.id].sort());
		expect(await tier('standard')).toEqual([sonnet.id]);
		expect(await tier('flagship')).toEqual([opus41.id]);

		// Prices per million tokens and badges, as the provider describes the model.
		const haikuOption = picker.locator(`[data-model="${haiku.id}"]`);
		await expect(haikuOption).toContainText('$0.10 in · $0.50 out');
		await expect(haikuOption.locator('[data-badge="tools"]')).toHaveText('tools');
		await expect(haikuOption.locator('[data-badge="search"]')).toHaveText('search');
		const freeOption = picker.locator(`[data-model="${museFree.id}"]`);
		await expect(freeOption).toContainText('free');
		await expect(freeOption.locator('[data-badge="free"]')).toHaveText('free');
		await expect(picker.locator(`[data-model="${sonnet.id}"]`)).toContainText(
			'$2.00 in · $10.00 out'
		);

		// The detail shows everything the provider says, and comes back to the list.
		await haikuOption.getByRole('button', { name: `About ${haiku.name}` }).click();
		const detail = picker.getByTestId('model-detail');
		await expect(detail).toContainText(haiku.id);
		await expect(detail).toBeInViewport();
		await picker.getByRole('button', { name: 'All models' }).click();

		// Typing part of a name narrows the list.
		await picker.getByTestId('model-search').fill('son');
		await expect(options).toHaveCount(1);
		await expect(options).toHaveAttribute('data-model', sonnet.id);
		await picker.getByTestId('model-search').fill('zzz');
		await expect(options).toHaveCount(0);
		await expect(picker).toContainText(/No model.s name or maker contains “zzz”/);
	});
});

// 3. Defaults follow the rule (definition of done 3).
test('with nothing chosen, every task shows its default, drawn cheapest first', async ({
	page
}) => {
	await signInFresh(page);
	const scout = await birth(page);
	await connect(page, 'test-models-a', 'Models A', 'test-key');
	await chooseKey(page, scout, 'Models A');

	for (const task of tasks) {
		await expect(page.getByTestId(`route-default-${task}`)).toHaveText('default');
	}
	const plan = await routeOf(page, 'plan');
	expect(plan.length).toBeGreaterThan(1);
	// Claude Opus 4.1 is not an economy model: never in plan's default. (Since recall R2 plan no
	// longer needs structured output, decision 10, so this is the tier rule, not a capability.)
	expect(plan).not.toContain(opus41.id);
	expect(plan).not.toContain(imageOnly);
	// A second maker among the fallbacks.
	const makers = plan.map((id) => id?.split('/')[0]);
	expect(makers.slice(1).some((maker) => maker !== makers[0])).toBe(true);

	// The API names the same default, and nothing stored.
	const view = await (await page.request.get(`/api/thinking/agents/${scout}/settings`)).json();
	const planView = view.routes.find((route: { task: string }) => route.task === 'plan');
	expect(planView).toMatchObject({ default: plan, models: plan, overridden: false });
	expect(view.settings.routes).toEqual([]);
});

// 4. Choosing (definition of done 3). A chat turn thinks on the `plan` route (agents stage 6).
test('an owner orders models for a task, may give plan a model without structured output, and is answered by the first', async ({
	page
}) => {
	await signInFresh(page);
	const scout = await birth(page);
	await connect(page, 'test-models-a', 'Models A', 'test-key');
	await chooseKey(page, scout, 'Models A');

	await editRoute(page, 'reply', [sonnet, haiku]);
	await expect(page.getByTestId('route-chosen-reply')).toHaveText('chosen here');
	await saveSettings(page);
	await expect(notice(page)).toContainText('Saved.');
	await page.reload();
	await expect(page.getByTestId('route-chosen-reply')).toHaveText('chosen here');
	await expect(page.getByTestId('route-default-reply')).toHaveCount(0);
	expect(await routeOf(page, 'reply')).toEqual([sonnet.id, haiku.id]);

	// The same for plan, which a chat message thinks with.
	await editRoute(page, 'plan', [sonnet, haiku]);
	await saveSettings(page);
	await expect(notice(page)).toContainText('Saved.');

	// Recall R2, decision 10: a turn acts through native tool calls and answers in plain text, so a
	// model that cannot answer in a set structure is no longer refused for plan.
	await editRoute(page, 'plan', [opus41, sonnet, haiku]);
	await saveSettings(page);
	await expect(notice(page)).toContainText('Saved.');
	await page.reload();
	expect(await routeOf(page, 'plan')).toEqual([opus41.id, sonnet.id, haiku.id]);
	await editRoute(page, 'plan', [sonnet, haiku]);
	await saveSettings(page);
	await expect(notice(page)).toContainText('Saved.');
	await page.reload();
	expect(await routeOf(page, 'plan')).toEqual([sonnet.id, haiku.id]);

	// A chat message is answered by the first model in plan's route, and the usage view names it.
	await answeredBy(page, scout, 'Which model are you?', 1, sonnet.id);
	await openThinking(page, scout);
	const turn = page.getByTestId('usage-record').filter({ hasText: 'plan' }).first();
	await expect(turn.getByTestId('usage-outcome')).toHaveText('answered');
	await expect(turn).toContainText(sonnet.id);
});

// 5. A model the provider dropped (definition of done 1).
test('a model the provider stops listing is marked and skipped', async ({ page }) => {
	await signInFresh(page);
	const scout = await birth(page);
	await connect(page, 'test-models-a', 'Models A', 'test-key');
	await chooseKey(page, scout, 'Models A');
	await setRoutes(page, scout, [{ task: 'plan', models: [sonnet.id, haiku.id] }]);
	await answeredBy(page, scout, 'Before', 1, sonnet.id);

	// The provider stops listing Sonnet, and the owner refreshes the list.
	await reconnect(page, 'Models A', `test-key drop:${sonnet.id}`);
	await openThinking(page, scout);
	await page.getByRole('button', { name: 'Refresh the list' }).click();
	await expect(notice(page)).toContainText(`Model list refreshed: ${listA.length - 1} models.`);
	const dropped = page.getByTestId('route-plan').locator(`li[data-model="${sonnet.id}"]`);
	await expect(dropped.locator('[data-badge="unlisted"]')).toHaveText(
		'not offered by this provider'
	);
	await expect(page.getByTestId('route-chosen-plan')).toBeVisible();

	await answeredBy(page, scout, 'After', 2, haiku.id);
});

// 6. Switching provider (definition of done 5).
test("an agent switched to another provider's key picks from its list and is answered by it", async ({
	page
}) => {
	await signInFresh(page);
	const scout = await birth(page);
	await connect(page, 'test-models-a', 'Models A', 'test-key');
	await chooseKey(page, scout, 'Models A');
	await setRoutes(page, scout, [
		{ task: 'plan', models: [sonnet.id, haiku.id] },
		{ task: 'reply', models: [haiku.id] }
	]);

	await connect(page, 'test-models-b', 'Models B', 'test-key');
	await chooseKey(page, scout, 'Models B');
	await expect(page.getByTestId('model-list-status')).toContainText(
		`${listB.length} models listed by test-models-b`
	);
	await page.getByTestId('add-model-plan').click();
	const options = page.getByTestId('model-picker').getByTestId('model-option');
	await expect(options).toHaveCount(listB.length);
	expect(
		(
			await options.evaluateAll((items) => items.map((item) => item.getAttribute('data-model')))
		).sort()
	).toEqual([...listB].sort());
	await page.keyboard.press('Escape');
	await expect(page.getByTestId('model-picker')).toBeHidden();

	// Routes saved on the old key name models the new provider does not list.
	for (const [task, id] of [
		['plan', sonnet.id],
		['plan', haiku.id],
		['reply', haiku.id]
	]) {
		await expect(
			page.getByTestId(`route-${task}`).locator(`li[data-model="${id}"] [data-badge="unlisted"]`)
		).toHaveText('not offered by this provider');
	}

	// So plan falls back to its default on B, which answers.
	const view = await (await page.request.get(`/api/thinking/agents/${scout}/settings`)).json();
	const plan = view.routes.find((route: { task: string }) => route.task === 'plan');
	expect(plan.unlisted).toEqual([sonnet.id, haiku.id]);
	expect(listB).toContain(plan.default[0]);
	expect(plan.models).toEqual(plan.default);
	await answeredBy(page, scout, 'Who answers now?', 1, plan.default[0]);
});

// 7. The list cannot be read (definition of done 6).
test("an agent keeps thinking on the kept list while the provider's list fails, and is refused without one", async ({
	page
}) => {
	await signInFresh(page);
	const scout = await birth(page);
	await connect(page, 'test-models-a', 'Models A', 'test-key');
	await chooseKey(page, scout, 'Models A');
	// Cheapest first (Sam, 2026-12-15): the free Muse Ember 1.1 leads the default route.
	await answeredBy(page, scout, 'While the list reads', 1, museFree.id);

	// The provider's list starts failing. The kept list still routes Scout's thinking.
	await reconnect(page, 'Models A', 'test-key fail-list');
	await answeredBy(page, scout, 'While the list fails', 2, museFree.id);
	await openThinking(page, scout);
	const status = page.getByTestId('model-list-status');
	await expect(status).toContainText(`${listA.length} models listed by test-models-a, refreshed`);
	await expect(status).toContainText(/refreshed \d{1,2} \w{3}, \d{2}:\d{2} UTC/);
	// Asked to refresh, the provider fails: the owner is told, and the kept list stays.
	await page.getByRole('button', { name: 'Refresh the list' }).click();
	await expect(page.getByRole('alert')).toContainText(unreadable);
	await page.reload();
	await expect(status).toContainText(`${listA.length} models listed by test-models-a, refreshed`);

	// A key whose list was never read, still failing: nothing to route on, so the turn is refused.
	await connect(page, 'test-models-a', 'Models A2', 'fail-list');
	await chooseKey(page, scout, 'Models A2');
	await expect(page.getByTestId('model-list-status')).toContainText(unreadable);
	const { sent } = await say(page, scout, 'With no list at all', 3);
	await expect(sent.getByTestId('chat-status')).toHaveText('refused');
	await expect(sent).toContainText(unreadable);
});

// 8. Permission: any member sees an agent's models; only an admin changes them.
test("a member who is not an admin sees an agent's routes and list but cannot change them", async ({
	browser
}) => {
	const admin = await newSession(browser);
	await signInFresh(admin);
	const scout = await birth(admin);
	await connect(admin, 'test-models-a', 'Models A', 'test-key');
	await chooseKey(admin, scout, 'Models A');

	const memberEmail = uniqueEmail('member');
	await admin.goto('/app/settings/organisation');
	await admin.getByLabel('Email', { exact: true }).fill(memberEmail);
	await admin.getByLabel('Role', { exact: true }).selectOption('user');
	await admin.getByRole('button', { name: 'Send invitation' }).click();
	const invitationId = await admin
		.getByRole('row')
		.filter({ hasText: memberEmail })
		.locator('input[name="invitationId"]')
		.inputValue();

	const member = await newSession(browser);
	await member.goto(`/invitations/${invitationId}`);
	await signIn(member, memberEmail);
	await expect(member).toHaveURL(new RegExp(`/invitations/${invitationId}$`));
	await member.getByRole('button', { name: 'Accept invitation' }).click();
	await expect(member).toHaveURL(/\/app$/);

	await openThinking(member, scout);
	await expect(member.getByTestId('model-list-status')).toContainText(
		`${listA.length} models listed by test-models-a`
	);
	expect((await routeOf(member, 'plan')).length).toBeGreaterThan(0);
	await expect(member.getByTestId('key-status')).toContainText('Models A.');
	for (const control of [
		member.getByTestId('add-model-plan'),
		member.getByRole('button', { name: 'Save', exact: true }),
		member.getByRole('button', { name: 'Refresh the list' }),
		member.getByLabel('Key for this agent'),
		member.getByRole('button', { name: /^Remove / })
	]) {
		await expect(control).toHaveCount(0);
	}
	await expect(
		member.getByText('Only an organisation admin can change models or the budget.')
	).toBeVisible();

	// A forced save is refused, through the API and through the page's own form action.
	const forced = await member.request.put(`/api/thinking/agents/${scout}/settings`, {
		data: { dailyBudgetMicroUsd: 1_000_000, routes: [{ task: 'plan', models: [haiku.id] }] }
	});
	expect(forced.status()).toBe(403);
	expect((await forced.json()).error.code).toBe('forbidden');
	const action = await member.evaluate(async (route) => {
		const form = new FormData();
		form.set('dailyBudgetUsd', '1');
		form.set('route-plan', route);
		const response = await fetch('?/save', {
			method: 'POST',
			body: form,
			headers: { 'x-sveltekit-action': 'true' }
		});
		return response.json();
	}, haiku.id);
	expect(action).toMatchObject({ type: 'failure', status: 403 });
	const view = await (await admin.request.get(`/api/thinking/agents/${scout}/settings`)).json();
	expect(view.settings.routes).toEqual([]);
});

// 9. The Expo app's path (Q12): a phone-only admin connects a key, chooses it, reads the whole
// picker, refreshes the list, and revokes the key, all through JSON.
test('an admin connects a model key, chooses it, refreshes its list, and revokes it through the JSON API', async ({
	page
}) => {
	await signInFresh(page);
	const scout = await birth(page);

	// The providers a key can be typed in for, with the fields to ask for.
	const providers = await page.request.get('/api/integrations/model-providers');
	expect(providers.status()).toBe(200);
	expect((await providers.json()).items).toEqual(
		expect.arrayContaining([{ id: 'test-models-a', name: 'Test models A', fields: ['apiKey'] }])
	);

	const connected = await page.request.post('/api/integrations/model-keys', {
		data: { provider: 'test-models-a', label: 'Phone key', credentials: { apiKey: 'test-key' } }
	});
	expect(connected.status(), await connected.text()).toBe(201);
	const key = (await connected.json()).key;
	expect(key).toMatchObject({ provider: 'test-models-a', label: 'Phone key', status: 'active' });
	const keys = await page.request.get('/api/integrations/model-keys');
	expect((await keys.json()).items).toEqual([key]);
	expect(await keys.text()).not.toContain('test-key');

	// Chosen for Scout with `connectionId`: the picker's whole model, never the provider's entry.
	const chosen = await page.request.put(`/api/thinking/agents/${scout}/settings`, {
		data: { dailyBudgetMicroUsd: 1_000_000, routes: [], connectionId: key.connectionId }
	});
	expect(chosen.status(), await chosen.text()).toBe(200);
	const view = await chosen.json();
	expect(view.settings.key).toEqual({ connectionId: key.connectionId, label: 'Phone key' });
	expect(view.models).toHaveLength(listA.length);
	const model = view.models.find((entry: { id: string }) => entry.id === sonnet.id);
	expect(model).toMatchObject({
		version: 'anthropic/claude-sonnet-5.5-20260928',
		released: '2026-09-28',
		openWeights: false,
		moderated: true,
		modalities: { input: ['text', 'image', 'file'], output: ['text'] },
		tools: { supported: true, forced: true },
		search: { supported: true },
		reasoning: { supported: true, mandatory: true, defaultEffort: 'high' },
		otherPrices: { perSearch: 10_000, cacheWrite1h: 4_000_000 },
		evidence: [{ source: 'Artificial Analysis', general: true }]
	});
	expect(model).not.toHaveProperty('source');

	// Refreshed now: the same list, read again.
	const refreshed = await page.request.post(`/api/thinking/agents/${scout}/models/refresh`, {
		data: {}
	});
	expect(refreshed.status(), await refreshed.text()).toBe(200);
	expect((await refreshed.json()).models).toHaveLength(listA.length);

	// A key whose provider cannot list: chosen, then refreshed, it says so.
	const failing = await page.request.post('/api/integrations/model-keys', {
		data: { provider: 'test-models-a', label: 'Failing key', credentials: { apiKey: 'fail-list' } }
	});
	const failingKey = (await failing.json()).key;
	await page.request.put(`/api/thinking/agents/${scout}/settings`, {
		data: { dailyBudgetMicroUsd: 1_000_000, routes: [], connectionId: failingKey.connectionId }
	});
	const unlisted = await page.request.post(`/api/thinking/agents/${scout}/models/refresh`, {
		data: {}
	});
	expect(unlisted.status()).toBe(503);
	expect((await unlisted.json()).error).toEqual({ code: 'models_unlisted', message: unreadable });

	// Revoked: the first key had no agent on it; the second takes Scout's key with it.
	const first = await page.request.delete(`/api/integrations/model-keys/${key.connectionId}`);
	expect(first.status()).toBe(200);
	expect(await first.json()).toMatchObject({ key: { status: 'revoked' }, agents: 0 });
	const second = await page.request.delete(
		`/api/integrations/model-keys/${failingKey.connectionId}`
	);
	expect(await second.json()).toMatchObject({ key: { status: 'revoked' }, agents: 1 });
	expect((await (await page.request.get('/api/integrations/model-keys')).json()).items).toEqual([]);
	const after = await (await page.request.get(`/api/thinking/agents/${scout}/settings`)).json();
	expect(after.keyConnected).toBe(false);
	expect(after.keys).toEqual([]);
});
