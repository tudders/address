// Thinking: each agent's models and budget, a test thought and what it cost, and the owner's overview
// of every agent. The e2e environment has no model key (APP_ENV=test), so thinking runs as a
// rehearsal: the whole path (screen, route, budget check, ledger, rollup) runs and no model is called.

import { expect, test, type Page } from '@playwright/test';

/** `DEV_OTP` fixes the code in the e2e environment (see `preview:e2e`). */
const OTP = '111111';

async function signInFresh(page: Page): Promise<void> {
	await page.goto('/login');
	await page
		.getByLabel('Email address')
		.fill(`owner-${crypto.randomUUID().slice(0, 8)}@example.com`);
	await page.getByRole('button', { name: 'Send one-time code' }).click();
	await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
	await page.getByLabel('One-time code').fill(OTP);
	await page.getByRole('button', { name: 'Verify and continue' }).click();
	await expect(page).toHaveURL(/\/app$/);
}

/** Births an agent and returns its id (ADR 0007). */
async function birth(page: Page, name: string): Promise<string> {
	const born = await page.request.post('/api/agents', {
		data: { name, purpose: 'Tests thinking.' }
	});
	expect(born.status()).toBe(201);
	return (await born.json()).agent.id;
}

test("an owner sets one agent's model and budget, sees a thought refused once it is spent, and sees it in the overview", async ({
	page
}) => {
	await signInFresh(page);
	const scout = await birth(page, 'Scout');
	const atlas = await birth(page, 'Atlas');

	await page.goto('/app/settings/organisation');
	await page.getByRole('link', { name: 'Thinking', exact: true }).click();
	await expect(page).toHaveURL(/\/app\/settings\/thinking$/);
	// Both agents start on the default budget, having spent nothing.
	await expect(page.getByTestId(`thinking-agent-${scout}`)).toContainText('$0.00 of $1.00');
	await expect(page.getByTestId(`thinking-agent-${atlas}`)).toContainText('$0.00 of $1.00');
	await expect(page.getByTestId('spent-today')).toContainText("of $2.00 all agents' daily budgets");

	// Models stage 1: with no key there is no provider list to pick from, so the owner's route is
	// chosen through the API here (models.e2e.ts picks from a list). The rehearsal routes over its
	// own fixed list, and the page shows the default for every other task.
	const chosen = await page.request.put(`/api/thinking/agents/${scout}/settings`, {
		data: {
			dailyBudgetMicroUsd: 1_000_000,
			routes: [{ task: 'reply', models: ['anthropic/claude-sonnet-5.5'] }]
		}
	});
	expect(chosen.status()).toBe(200);

	await page.getByRole('link', { name: 'Thinking settings for Scout' }).click();
	await expect(page).toHaveURL(new RegExp(`/app/agents/${scout}/thinking$`));
	await expect(page.getByTestId('key-status')).toContainText('Rehearsal.');
	const reply = page.locator('[data-route="reply"]');
	await expect(reply).toContainText('anthropic/claude-sonnet-5.5');
	await expect(reply).toContainText('Chosen here.');
	await expect(page.locator('[data-route="classify"]')).toContainText(
		'anthropic/claude-haiku-5.5, then meta/muse-ember, then google/gemini-3.8-flash'
	);
	await expect(page.locator('[data-route="classify"]')).not.toContainText('Chosen here.');
	await expect(page.getByText('Nothing yet.')).toBeVisible();

	// Raise this agent's budget. The page is never reloaded, and the chosen route is kept.
	await page.evaluate(() => {
		(window as unknown as { __alive?: boolean }).__alive = true;
	});
	await page.getByLabel('Daily budget (USD)').fill('2.5');
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByRole('status')).toContainText('Scout now stops thinking at $2.50 a day');
	await expect(reply).toContainText('anthropic/claude-sonnet-5.5');
	await expect(reply).toContainText('Chosen here.');
	expect(await page.evaluate(() => (window as unknown as { __alive?: boolean }).__alive)).toBe(
		true
	);

	// A test thought runs the classify route and is recorded with its cost, in this agent's ledger.
	await page.getByRole('button', { name: 'Send a test thought' }).click();
	await expect(page.getByTestId('test-thought')).toContainText('Rehearsal: no model was called.');
	await expect(page.getByTestId('test-thought')).toContainText('Claude Haiku 5.5');
	const latest = page.getByTestId('usage-record').first();
	await expect(latest.getByTestId('usage-outcome')).toHaveText('answered');
	await expect(latest).toContainText('anthropic/claude-haiku-5.5');
	await expect(page.getByTestId('usage-by-model')).toContainText('anthropic/claude-haiku-5.5');
	await expect(page.getByTestId('spent-today')).toContainText('of $2.50 daily budget');

	// A budget of zero pauses this agent's thinking: the next thought is refused, and recorded.
	await page.getByLabel('Daily budget (USD)').fill('0');
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByRole('status')).toContainText('stops thinking at $0.00 a day');
	await page.getByRole('button', { name: 'Send a test thought' }).click();
	await expect(page.getByRole('alert')).toContainText("This agent's daily model budget is used.");
	const refused = page.getByTestId('usage-record').first();
	await expect(refused.getByTestId('usage-outcome')).toHaveText('refused');
	await expect(refused).toContainText("This agent's daily model budget is used.");

	// The other agent is untouched, and the overview catches up within seconds.
	await page.getByRole('link', { name: "All agents' thinking" }).click();
	await expect(page).toHaveURL(/\/app\/settings\/thinking$/);
	await expect(async () => {
		await page.goto('/app/settings/thinking');
		await expect(page.getByTestId(`thinking-agent-${scout}`)).toContainText('of $0.00');
		await expect(page.getByTestId(`thinking-agent-${scout}`)).not.toContainText('$0.00 of $0.00');
	}).toPass({ timeout: 15_000 });
	await expect(page.getByTestId(`thinking-agent-${atlas}`)).toContainText('$0.00 of $1.00');
	await expect(page.getByTestId('usage-by-model')).toContainText('anthropic/claude-haiku-5.5');
});

test("the thinking API reads and changes one agent's settings, its usage, and the overview", async ({
	page
}) => {
	await signInFresh(page);
	const api = page.request;
	const agentId = await birth(page, 'Scout');

	const settings = await api.get(`/api/thinking/agents/${agentId}/settings`);
	expect(settings.status()).toBe(200);
	const body = await settings.json();
	expect(body).toMatchObject({
		agent: agentId,
		// No key chosen for this agent (stage 5), and none connected to choose from: it rehearses.
		settings: { version: 0, dailyBudgetMicroUsd: 1_000_000, routes: [], key: null },
		keys: [],
		keyConnected: false,
		rehearsal: true,
		canChange: true,
		// No key, so no provider list (models stage 1); the rehearsal's defaults are still shown.
		list: null,
		models: []
	});
	expect(body.routes.map((route: { task: string }) => route.task)).toEqual([
		'reply',
		'plan',
		'summarise',
		'classify',
		'reason',
		'extract'
	]);
	expect(body.routes.find((route: { task: string }) => route.task === 'reply')).toMatchObject({
		default: ['anthropic/claude-haiku-5.5', 'meta/muse-ember', 'google/gemini-3.8-flash'],
		overridden: false,
		unlisted: []
	});

	const saved = await api.put(`/api/thinking/agents/${agentId}/settings`, {
		data: {
			dailyBudgetMicroUsd: 3_000_000,
			routes: [{ task: 'plan', models: ['anthropic/claude-opus-5.5'] }]
		}
	});
	expect(saved.status()).toBe(200);
	expect((await saved.json()).settings).toMatchObject({
		version: 1,
		dailyBudgetMicroUsd: 3_000_000,
		routes: [{ task: 'plan', models: ['anthropic/claude-opus-5.5'] }]
	});

	const usage = await api.get(`/api/thinking/agents/${agentId}/usage?days=7`);
	expect(usage.status()).toBe(200);
	expect(await usage.json()).toMatchObject({
		days: 7,
		budget: { dailyMicroUsd: 3_000_000, spentTodayMicroUsd: 0 },
		totals: { today: { calls: 0 } },
		byDay: expect.any(Array),
		recent: []
	});

	// The new budget reaches the overview within seconds.
	await expect
		.poll(
			async () => {
				const overview = await (await api.get('/api/thinking/usage?days=7')).json();
				return overview.agents;
			},
			{ timeout: 15_000 }
		)
		.toEqual([expect.objectContaining({ agentId, dailyBudgetMicroUsd: 3_000_000, calls: 0 })]);
	expect(await (await api.get('/api/thinking/usage')).json()).toMatchObject({
		days: 7,
		budget: { dailyMicroUsd: 3_000_000, spentTodayMicroUsd: 0 },
		byDay: expect.any(Array),
		byModel: []
	});

	const refusals: [Promise<import('@playwright/test').APIResponse>, number, string][] = [
		[
			api.put(`/api/thinking/agents/${agentId}/settings`, {
				data: { dailyBudgetMicroUsd: 1, routes: [{ task: 'reply', models: ['who/knows'] }] }
			}),
			400,
			'invalid_settings'
		],
		[
			api.put(`/api/thinking/agents/${agentId}/settings`, {
				data: { dailyBudgetMicroUsd: 1, routes: [], organizationId: 'someone-else' }
			}),
			400,
			'invalid_request'
		],
		[
			// The organisation-wide settings shape is gone: an agent's settings have no `agents`.
			api.put(`/api/thinking/agents/${agentId}/settings`, {
				data: { dailyBudgetMicroUsd: 1, routes: [], agents: [] }
			}),
			400,
			'invalid_request'
		],
		[
			api.put(`/api/thinking/agents/${agentId}/settings`, {
				headers: { 'content-type': 'application/xml' },
				data: '<settings/>'
			}),
			415,
			'unsupported_media_type'
		],
		[api.get('/api/thinking/agents/nobody-here/settings'), 404, 'not_found'],
		[api.get('/api/thinking/agents/nobody-here/usage'), 404, 'not_found'],
		[api.get(`/api/thinking/agents/${agentId}/usage?days=lots`), 400, 'invalid_request'],
		[api.get('/api/thinking/usage?days=lots'), 400, 'invalid_request']
	];
	for (const [pending, status, code] of refusals) {
		const response = await pending;
		expect(response.status(), code).toBe(status);
		expect((await response.json()).error.code).toBe(code);
	}
});

test("another organisation's agent is not found", async ({ browser }) => {
	const ownerA = await browser.newPage();
	await signInFresh(ownerA);
	const agentId = await birth(ownerA, 'Private');

	const ownerB = await browser.newPage();
	await signInFresh(ownerB);
	expect((await ownerB.request.get(`/api/thinking/agents/${agentId}/settings`)).status()).toBe(404);
	expect((await ownerB.goto(`/app/agents/${agentId}/thinking`))?.status()).toBe(404);
});

// Stage 6: a chat message is a turn, and the turn is a `plan` thought in the agent's own ledger,
// caused by the message. See features/agents/stage6/docs/E2E.md.

test("an owner's chat turn shows as a plan thought in the agent's usage view", async ({ page }) => {
	await signInFresh(page);
	const api = page.request;
	const agentId = await birth(page, 'Scout');

	const sent = await api.post(`/api/agents/${agentId}/messages`, {
		data: { body: 'What can you do?', clientId: crypto.randomUUID() }
	});
	expect(sent.status()).toBe(202);
	const { message } = await sent.json();

	// Since recall R1 the message is also extracted: a second thought on the same ledger, task
	// `extract`, which may land before or after the turn's. Each is asserted on its own.
	const recent = async () => {
		const usage = await (await api.get(`/api/thinking/agents/${agentId}/usage`)).json();
		return usage.recent.map((record: { task: string; outcome: string; causeId: string }) => [
			record.task,
			record.outcome,
			record.causeId
		]) as string[][];
	};
	await expect
		.poll(async () => (await recent()).filter(([task]) => task === 'plan'), { timeout: 30_000 })
		.toEqual([['plan', 'answered', message.id]]);
	await expect
		.poll(async () => (await recent()).filter(([task]) => task === 'extract'), {
			timeout: 30_000
		})
		.toEqual([['extract', 'answered', expect.stringMatching(/^extract:\d+-\d+$/)]]);

	await page.goto(`/app/agents/${agentId}/thinking`);
	const latest = page.getByTestId('usage-record').filter({ hasText: 'plan' }).first();
	await expect(latest.getByTestId('usage-outcome')).toHaveText('answered');
	await expect(latest).toContainText('plan');
	await expect(latest).toContainText('anthropic/claude-haiku-5.5');
});
