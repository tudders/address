import { describe, expect, it, vi } from 'vitest';

import type { ModelConnections } from './adapters/connection/connections';
import { createInMemoryThinking } from './server';

// A connection that changes (models stage 1, contracts.md seam 3): a revoked key's kept model list
// is dropped with it; a reconnected key keeps its list, so its agents still have one to fall back on
// when the provider's list cannot be read (behavioural.md, "When the list cannot be read").

const listed = (id: string) => ({
	id,
	name: id,
	maker: id.split('/')[0],
	limits: { contextWindow: 1_000_000, maxOutputTokens: 128_000 },
	modalities: { input: ['text'], output: ['text'] },
	tools: { supported: true },
	search: { supported: true },
	reasoning: { supported: false },
	structure: { schema: true, json: true },
	sampling: [],
	prices: { input: 0.1, output: 0.5 },
	evidence: [],
	source: { id }
});

const scope = { organizationId: 'org-1', agent: { id: 'a-scout', name: 'Scout' } };
const key = { connectionId: 'conn-1', label: 'Personal' };

async function keyedScout() {
	let readable = true;
	const listModels = vi.fn<ModelConnections['listModels']>(async () =>
		readable
			? { ok: true, value: { models: [listed('lab/fast')] }, provider: 'test-provider' }
			: { ok: false, error: { code: 'unavailable', message: 'Down.', retryable: true } }
	);
	const thinking = createInMemoryThinking({
		rehearsal: false,
		connections: {
			listModels,
			converse: async () => ({
				ok: false,
				error: { code: 'unavailable', message: 'Not called.', retryable: true }
			})
		},
		keys: {
			list: async () => [key],
			seal: async () => ({ ...key, sealed: 'sealed:conn-1' })
		}
	});
	await thinking.changeSettings({
		scope,
		actor: 'user:alice',
		settings: { routes: [], dailyBudgetMicroUsd: 1_000_000 },
		connectionId: key.connectionId
	});
	return { thinking, listModels, failList: () => (readable = false) };
}

describe('a model key that changes', () => {
	it('keeps its model list when reconnected, to fall back on while the list fails', async () => {
		const { thinking, listModels, failList } = await keyedScout();
		expect(listModels).toHaveBeenCalledTimes(1);

		await thinking.rekey([scope], key.connectionId, { ...key, sealed: 'sealed:conn-1:new' });
		failList();

		expect((await thinking.viewSettings(scope)).list?.models.map((model) => model.id)).toEqual([
			'lab/fast'
		]);
		expect(await thinking.refreshModels(scope)).toMatchObject({
			stale: true,
			models: [{ id: 'lab/fast' }]
		});
	});

	it('drops its model list when revoked', async () => {
		const { thinking, listModels } = await keyedScout();

		expect(await thinking.rekey([scope], key.connectionId, null)).toBe(1);
		// Chosen again, the key's list is read afresh: nothing of the revoked one was kept.
		await thinking.changeSettings({
			scope,
			actor: 'user:alice',
			settings: { routes: [], dailyBudgetMicroUsd: 1_000_000 },
			connectionId: key.connectionId
		});
		expect(listModels).toHaveBeenCalledTimes(2);
	});
});
