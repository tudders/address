import { describe, expect, it } from 'vitest';

import { executeOperation } from '../../../application/execute-operation';
import type { IntegrationDependencies } from '../../../application/dependencies';
import type { ListedModel } from '../../../domain/ai-generate';
import type { IntegrationConnection } from '../../../ports/connection-repository';
import { createProvider as createA } from '../test-models-a/provider';
import { createProvider as createB } from '../test-models-b/provider';

// The E2E model providers (models stage 1): fixed lists, steered by the API key so an E2E run needs
// no global state. Run through the real executor, so their output is held to the shared schemas.

const connection: IntegrationConnection = {
	id: 'conn-test',
	organizationId: 'org-1',
	providerId: 'test-models-a',
	externalAccountId: null,
	displayName: 'Test models A',
	authMode: 'api-key',
	credentialRef: 'ref-1',
	grantedScopes: [],
	status: 'active',
	expiresAt: null,
	refreshAfter: null,
	createdBy: 'user-1',
	createdAt: '2026-12-14T00:00:00.000Z',
	updatedAt: '2026-12-14T00:00:00.000Z'
};

function run(
	provider: 'a' | 'b',
	apiKey: string,
	operationId: string,
	input: unknown,
	onPartial?: (delta: string) => void
) {
	const deps: IntegrationDependencies = {
		connections: {
			findById: async () => ({ ...connection, providerId: `test-models-${provider}` }),
			listByOrganisation: async () => [],
			save: async () => {},
			updateStatus: async () => null
		},
		credentials: {
			resolve: async () => ({ apiKey }),
			open: async () => ({ apiKey }),
			seal: async () => ({}) as never,
			store: async () => {},
			delete: async () => {}
		},
		loadProvider: async () => (provider === 'a' ? createA() : createB())
	};
	return executeOperation(deps, {
		organizationId: 'org-1',
		connectionId: connection.id,
		operationId,
		input,
		onPartial
	});
}

async function list(provider: 'a' | 'b', apiKey = 'test-key') {
	const result = await run(provider, apiKey, 'models.list', {});
	if (!result.ok) throw new Error(result.error.message);
	return (result.value as { models: ListedModel[] }).models;
}

const ids = (models: ListedModel[]) => models.map((model) => model.id);
const messages = [{ role: 'user', content: 'Hello Scout' }];

describe('test-models-a', () => {
	it('lists a fixed, real-shaped list: two makers, a free model, an image-only model', async () => {
		const models = await list('a');

		expect(ids(models)).toEqual([
			'anthropic/claude-sonnet-5.5',
			'anthropic/claude-haiku-5.5',
			'google/gemini-3.8-flash',
			'anthropic/claude-opus-4.1',
			'google/gemini-nano-banana-3',
			'meta/muse-ember-1.1:free'
		]);
		const by = (id: string) => models.find((model) => model.id === id);
		expect(by('anthropic/claude-opus-4.1')?.structure).toEqual({ schema: false, json: false });
		expect(by('google/gemini-nano-banana-3')?.modalities.output).toEqual(['image']);
		expect(by('meta/muse-ember-1.1:free')?.prices).toEqual({
			input: 0,
			output: 0,
			perSearchUsd: 0
		});
		expect(models.filter((model) => model.name.toLowerCase().includes('son'))).toHaveLength(1);
	});

	it('leaves out each model the key says to drop', async () => {
		const models = await list(
			'a',
			'test-key drop:anthropic/claude-sonnet-5.5,drop:meta/muse-ember-1.1:free'
		);

		expect(ids(models)).not.toContain('anthropic/claude-sonnet-5.5');
		expect(ids(models)).not.toContain('meta/muse-ember-1.1:free');
		expect(ids(models)).toContain('anthropic/claude-haiku-5.5');
	});

	it('fails its list as unavailable when the key says fail-list', async () => {
		const result = await run('a', 'test-key fail-list', 'models.list', {});

		expect(result).toMatchObject({ ok: false, error: { code: 'unavailable', retryable: true } });
	});

	it('answers deterministically, naming the model that answered', async () => {
		const first = await run('a', 'k', 'chat.converse', {
			model: 'anthropic/claude-haiku-5.5',
			messages
		});
		const again = await run('a', 'k', 'chat.converse', {
			model: 'anthropic/claude-haiku-5.5',
			messages
		});

		expect(first).toEqual(again);
		expect(first).toMatchObject({
			ok: true,
			value: {
				text: 'Claude Haiku 5.5 (anthropic/claude-haiku-5.5) answered: "Hello Scout"',
				model: 'anthropic/claude-haiku-5.5',
				usage: { cachedInputTokens: 0, cacheWriteTokens: 0 }
			}
		});
	});

	it('streams the same answer when asked', async () => {
		const deltas: string[] = [];

		const result = await run(
			'a',
			'k',
			'chat.converse',
			{ model: 'anthropic/claude-sonnet-5.5', messages },
			(delta) => deltas.push(delta)
		);

		expect(deltas.length).toBeGreaterThan(1);
		expect(result).toMatchObject({ ok: true, value: { text: deltas.join('') } });
	});

	it('calls a tool when one is required, and cites a source when asked to search', async () => {
		const result = await run('a', 'k', 'chat.converse', {
			model: 'anthropic/claude-haiku-5.5',
			messages,
			tools: [{ name: 'lookup', parameters: { type: 'object', properties: {} } }],
			toolChoice: { name: 'lookup' },
			webSearch: {}
		});

		expect(result).toMatchObject({
			ok: true,
			value: {
				toolCalls: [{ name: 'lookup', arguments: '{}' }],
				citations: [{ url: expect.stringMatching(/^https:\/\//) }],
				usage: { searches: 1 }
			}
		});
	});

	it('refuses a model it does not serve, a dropped one, and the image-only one', async () => {
		for (const [apiKey, model] of [
			['k', 'openai/gpt-6.2-sol'],
			['k drop:anthropic/claude-sonnet-5.5', 'anthropic/claude-sonnet-5.5'],
			['k', 'google/gemini-nano-banana-3']
		]) {
			const result = await run('a', apiKey, 'chat.converse', { model, messages });
			expect(result).toMatchObject({ ok: false, error: { code: 'invalid-request' } });
		}
	});

	it('refuses a connection with no key', async () => {
		const result = await createA().testConnection({
			organizationId: 'org-1',
			connectionId: 'c',
			credentials: {}
		});
		expect(result).toMatchObject({ ok: false, error: { code: 'authentication' } });
	});
});

describe('test-models-b', () => {
	it('lists a different list, sharing no model with A but Muse Ember’s maker', async () => {
		const b = await list('b');

		expect(ids(b)).toEqual([
			'openai/gpt-5.4-mini',
			'openai/gpt-6.2-sol',
			'x-ai/grok-4.7',
			'meta/muse-ember'
		]);
		const a = await list('a');
		expect(ids(b).filter((id) => ids(a).includes(id))).toEqual([]);
	});

	it('answers as its own models', async () => {
		const result = await run('b', 'k', 'chat.converse', { model: 'x-ai/grok-4.7', messages });

		expect(result).toMatchObject({
			ok: true,
			value: { text: 'Grok 4.7 (x-ai/grok-4.7) answered: "Hello Scout"' }
		});
	});
});
