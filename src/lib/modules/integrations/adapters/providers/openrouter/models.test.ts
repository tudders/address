import { afterEach, describe, expect, it, vi } from 'vitest';

import { createValidator } from '$lib/shared/validation';
import { modelsList, type ListedModel } from '../../../domain/ai-generate';
import recorded from './fixtures/models.json';
import { createProvider } from './provider';

// `models.list` on OpenRouter, replayed from a recorded response: entries copied unchanged from
// `GET https://openrouter.ai/api/v1/models` on 2026-12-14 (468 models then), trimmed to the ones
// that prove a rule, with each Design Arena list cut to two rows. Nothing leaves the machine.

afterEach(() => {
	vi.unstubAllGlobals();
});

const context = {
	organizationId: 'org-1',
	connectionId: 'conn-1',
	credentials: { apiKey: 'sk-or-tenant' }
};

function serves(response: () => Response) {
	const fetched = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
		response()
	);
	vi.stubGlobal('fetch', fetched);
	return fetched;
}

async function list(settings?: (key: string) => string | undefined) {
	const result = await createProvider(settings).operations['models.list'](context, {});
	if (!result.ok) throw new Error(result.error.message);
	return (result.value as { models: ListedModel[] }).models;
}

const byId = (models: ListedModel[], id: string) => models.find((model) => model.id === id);
const entry = (id: string) => recorded.data.find((model) => model.id === id);

describe('models.list on OpenRouter', () => {
	it('asks OpenRouter itself for its list, with the tenant key, even when calls go through AI Gateway', async () => {
		const fetched = serves(() => Response.json(recorded));
		const gateway: Record<string, string> = {
			CF_ACCOUNT_ID: 'acct',
			AI_GATEWAY_ID: 'gw',
			AI_GATEWAY_TOKEN: 'cf-token'
		};

		await list((key) => gateway[key]);

		const [url, init] = fetched.mock.calls[0];
		expect(url).toBe('https://openrouter.ai/api/v1/models');
		expect(init.method).toBe('GET');
		const headers = init.headers as Record<string, string>;
		expect(headers.authorization).toBe('Bearer sk-or-tenant');
		expect(headers).not.toHaveProperty('cf-aig-authorization');
	});

	it('lists only models that can converse, and passes its own schema', async () => {
		serves(() => Response.json(recorded));

		const models = await list();

		expect(createValidator(modelsList.output).parse({ models }).ok).toBe(true);
		const ids = models.map((model) => model.id);
		// `:batch` ids serve only `/api/v1/batches`.
		expect(ids).not.toContain('google/gemini-3.8-flash:batch');
		expect(ids).not.toContain('deepseek/deepseek-v4.1-flash:batch');
		// A router publishes no price of its own (`-1`): nothing to budget a call by.
		expect(ids).not.toContain('openrouter/auto');
		expect(ids).toEqual([
			'anthropic/claude-haiku-5.5',
			'~anthropic/claude-haiku-latest',
			'meta/muse-ember',
			'meta/muse-ember-1.1:free',
			'google/gemini-3.8-flash',
			'deepseek/deepseek-v4.1-flash',
			'google/gemini-nano-banana-3',
			'z-ai/glm-4.5v',
			'openai/gpt-4o-mini',
			'minimax/minimax-m3.1-flash',
			'openai/gpt-5.6-cyber'
		]);
	});

	it('keeps an entry that does not say which endpoints serve it', async () => {
		const haiku = entry('anthropic/claude-haiku-5.5');
		const unsaid: Record<string, unknown> = { ...haiku };
		delete unsaid.endpoints;
		serves(() => Response.json({ data: [unsaid] }));

		expect((await list()).map((model) => model.id)).toEqual(['anthropic/claude-haiku-5.5']);
	});

	it('describes Claude Haiku 5.5 in full, in the app’s terms', async () => {
		serves(() => Response.json(recorded));

		const haiku = byId(await list(), 'anthropic/claude-haiku-5.5');

		expect(haiku).toMatchObject({
			id: 'anthropic/claude-haiku-5.5',
			version: 'anthropic/claude-haiku-5.5-20261007',
			name: 'Claude Haiku 5.5',
			maker: 'anthropic',
			released: '2026-10-07',
			openWeights: false,
			limits: { contextWindow: 1_000_000, maxOutputTokens: 128_000 },
			modalities: { input: ['text', 'image', 'file'], output: ['text'] },
			tools: { supported: true, forced: true, parallel: false, strict: false },
			search: { supported: true, options: false },
			reasoning: {
				supported: true,
				mandatory: false,
				efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
				defaultEffort: 'medium',
				returnsText: true
			},
			structure: { schema: true, json: true },
			sampling: ['stop'],
			prices: {
				input: 0.1,
				output: 0.5,
				cachedInput: 0.01,
				cacheWrite: 0.125,
				cacheWrite1h: 0.2,
				perSearchUsd: 0.01,
				longContext: {
					aboveInputTokens: 100_000,
					input: 0.5,
					output: 2.5,
					cachedInput: 0.05,
					cacheWrite: 0.625
				}
			},
			moderated: true
		});
		expect(haiku?.description).toMatch(/^Claude Haiku 5.5 is Anthropic's small, fast model/);
		expect(haiku?.source).toEqual(entry('anthropic/claude-haiku-5.5'));
	});

	it('leaves out what OpenRouter does not say, rather than zeroing it', async () => {
		serves(() => Response.json(recorded));

		const haiku = byId(await list(), 'anthropic/claude-haiku-5.5');

		for (const absent of ['retires', 'knowledgeCutoff']) expect(haiku).not.toHaveProperty(absent);
		expect(haiku?.limits).not.toHaveProperty('perRequest');
		for (const absent of [
			'reasoning',
			'audioIn',
			'audioOut',
			'imageIn',
			'imageOut',
			'perRequestUsd'
		])
			expect(haiku?.prices).not.toHaveProperty(absent);
	});

	it('marks the Artificial Analysis intelligence index as the general figure', async () => {
		serves(() => Response.json(recorded));

		const haiku = byId(await list(), 'anthropic/claude-haiku-5.5');

		const general = haiku?.evidence.filter((figure) => figure.general);
		expect(general).toEqual([
			{ source: 'Artificial Analysis', name: 'Intelligence index', value: 37, general: true }
		]);
		expect(haiku?.evidence).toContainEqual({
			source: 'Artificial Analysis',
			name: 'Finance and accounting index',
			value: 44
		});
		// A null index is not a zero.
		expect(haiku?.evidence.map((figure) => figure.name)).not.toContain('Coding index');
		expect(haiku?.evidence).toContainEqual({
			source: 'Design Arena',
			name: 'Agents arena',
			category: 'codetovideo',
			value: 1101,
			rank: 24
		});
	});

	it('says which model an alias stands for', async () => {
		serves(() => Response.json(recorded));

		const alias = byId(await list(), '~anthropic/claude-haiku-latest');

		expect(alias).toMatchObject({
			version: 'anthropic/claude-haiku-5.5',
			name: 'Claude Haiku Latest',
			maker: 'anthropic',
			evidence: []
		});
	});

	it('knows reasoning that cannot be turned off, and the efforts it accepts', async () => {
		serves(() => Response.json(recorded));
		const models = await list();

		expect(byId(models, 'google/gemini-3.8-flash')?.reasoning).toEqual({
			supported: true,
			mandatory: true,
			efforts: ['low', 'medium', 'high'],
			defaultEffort: 'medium',
			returnsText: true
		});
		expect(byId(models, 'meta/muse-ember')?.reasoning).toMatchObject({
			mandatory: true,
			efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
			defaultEffort: 'max'
		});
		expect(byId(models, 'openai/gpt-4o-mini')?.reasoning).toEqual({ supported: false });
	});

	it('tells free Muse Ember 1.1 from paid Muse Ember: no search, every price zero', async () => {
		serves(() => Response.json(recorded));
		const models = await list();

		const free = byId(models, 'meta/muse-ember-1.1:free');
		expect(free).toMatchObject({
			name: 'Muse Ember 1.1 (free)',
			version: 'meta/muse-ember-1.1-20261208',
			search: { supported: false },
			tools: { supported: true },
			prices: { input: 0, output: 0 }
		});
		expect(free?.prices).not.toHaveProperty('perSearchUsd');
		expect(byId(models, 'meta/muse-ember')).toMatchObject({
			version: 'meta/muse-ember-20261109',
			search: { supported: true },
			prices: { input: 0.1, output: 0.5, perSearchUsd: 0.0025 }
		});
	});

	it('reads search from the search options a model takes, too', async () => {
		serves(() => Response.json(recorded));

		expect(byId(await list(), 'openai/gpt-4o-mini')?.search).toEqual({
			supported: true,
			options: true
		});
	});

	it('maps DeepSeek V4.1 Flash: open weights, parallel tools, sampling, no search', async () => {
		serves(() => Response.json(recorded));

		const flash = byId(await list(), 'deepseek/deepseek-v4.1-flash');

		expect(flash).toMatchObject({
			openWeights: true,
			tools: { supported: true, forced: true, parallel: true, strict: false },
			search: { supported: false },
			reasoning: { efforts: ['none', 'low', 'high', 'max'], defaultEffort: 'high' },
			prices: { input: 0.05, output: 0.48, cachedInput: 0.018 }
		});
		expect(flash?.sampling).toEqual([
			'temperature',
			'top_p',
			'top_k',
			'min_p',
			'seed',
			'frequency_penalty',
			'presence_penalty',
			'repetition_penalty',
			'stop',
			'logprobs',
			'top_logprobs',
			'logit_bias'
		]);
	});

	it('keeps a model that also makes images, with what it takes and gives', async () => {
		serves(() => Response.json(recorded));

		expect(byId(await list(), 'google/gemini-nano-banana-3')).toMatchObject({
			modalities: { input: ['image', 'text'], output: ['image', 'text'] },
			structure: { schema: false, json: false },
			prices: { input: 1.5, output: 7.5 }
		});
	});

	it('carries a retirement date and a knowledge cut-off as given', async () => {
		serves(() => Response.json(recorded));

		expect(byId(await list(), 'z-ai/glm-4.5v')).toMatchObject({
			retires: '2026-12-31',
			knowledgeCutoff: '2024-12-31'
		});
	});

	it('takes only a long-context price as long-context, not a price by time of day', async () => {
		serves(() => Response.json(recorded));

		const minimax = byId(await list(), 'minimax/minimax-m3.1-flash');

		expect(minimax?.prices).not.toHaveProperty('longContext');
		expect(minimax?.source).toMatchObject({ pricing: { overrides: expect.any(Array) } });
	});

	it('fails as unavailable when OpenRouter is down, and names a rejected key', async () => {
		serves(() => new Response('upstream', { status: 503 }));
		const down = await createProvider().operations['models.list'](context, {});
		expect(down).toMatchObject({ ok: false, error: { code: 'unavailable', retryable: true } });

		serves(() => new Response('no', { status: 401 }));
		const refused = await createProvider().operations['models.list'](context, {});
		expect(refused).toMatchObject({ ok: false, error: { code: 'authentication' } });
	});

	it('fails when the list is not one', async () => {
		serves(() => Response.json({ models: 'none' }));

		const result = await createProvider().operations['models.list'](context, {});

		expect(result).toMatchObject({ ok: false, error: { code: 'provider-error' } });
	});
});
