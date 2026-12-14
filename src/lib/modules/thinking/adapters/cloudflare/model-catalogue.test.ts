import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModelConnections } from '../connection/connections';
import {
	createKvModelCatalogue,
	modelCatalogueRules,
	type ModelListStore
} from './model-catalogue';

// The cached model list (models stage 1, decision 1): KV `models:v1:<connectionId>`, fresh for six
// hours, kept seven days as the copy to fall back on, refreshed when stale or asked. A fake KV and a
// fake provider stand in for `MODELS_KV` and the connection's `models.list`.

/** A `models.list` entry as the contract shapes it, trimmed from the provider's real list. */
function listed(id: string, search = true) {
	return {
		id,
		name: id,
		maker: id.split('/')[0],
		limits: { contextWindow: 1_000_000, maxOutputTokens: 128_000 },
		modalities: { input: ['text', 'image'], output: ['text'] },
		tools: { supported: true },
		search: { supported: search },
		reasoning: { supported: false },
		structure: { schema: true, json: true },
		sampling: [],
		prices: { input: 0.1, output: 0.5 },
		evidence: [],
		source: { id }
	};
}

function fakeKv() {
	const values = new Map<string, { value: string; ttl: number }>();
	const store: ModelListStore & { values: typeof values; broken: boolean } = {
		values,
		broken: false,
		async get(key) {
			if (store.broken) throw new Error('KV down');
			return values.get(key)?.value ?? null;
		},
		async put(key, value, options) {
			if (store.broken) throw new Error('KV down');
			values.set(key, { value, ttl: options.expirationTtl });
		},
		async delete(key) {
			values.delete(key);
		}
	};
	return store;
}

let clock: Date;
let kv: ReturnType<typeof fakeKv>;
let answer: Awaited<ReturnType<ModelConnections['listModels']>>;
let listModels: ReturnType<typeof vi.fn<ModelConnections['listModels']>>;

const hours = (n: number) => n * 3_600_000;
const later = (ms: number) => {
	clock = new Date(clock.getTime() + ms);
};

const request = {
	organizationId: 'org-1',
	connectionId: 'conn-1',
	sealed: 'sealed:conn-1'
};

function catalogue() {
	return createKvModelCatalogue({ store: kv, connections: { listModels }, now: () => clock });
}

beforeEach(() => {
	clock = new Date('2026-12-14T09:00:00Z');
	kv = fakeKv();
	answer = {
		ok: true,
		provider: 'provider-a',
		value: { models: [listed('anthropic/claude-haiku-5.5'), listed('deepseek/v4-flash', false)] }
	};
	listModels = vi.fn<ModelConnections['listModels']>(async () => answer);
});

describe("a key's model list", () => {
	it('is read from the provider once, keeping only models an owner can pick, and then kept', async () => {
		const models = catalogue();

		const first = await models.models(request);
		const second = await models.models(request);

		expect(first).toMatchObject({ provider: 'provider-a', stale: false, listedAt: clock });
		expect(first?.models.map((model) => model.id)).toEqual(['anthropic/claude-haiku-5.5']);
		expect(first?.models[0]).toMatchObject({
			provider: 'provider-a',
			source: { id: 'anthropic/claude-haiku-5.5' }
		});
		expect(second).toEqual(first);
		expect(listModels).toHaveBeenCalledTimes(1);
		expect(listModels).toHaveBeenCalledWith({ organizationId: 'org-1', sealed: 'sealed:conn-1' });
		expect([...kv.values.keys()]).toEqual(['models:v1:conn-1']);
		expect(kv.values.get('models:v1:conn-1')?.ttl).toBe(7 * 24 * 3_600);
	});

	it('is read from the provider again once it is six hours old', async () => {
		const models = catalogue();
		await models.models(request);
		later(hours(6) - 1);
		await models.models(request);
		expect(listModels).toHaveBeenCalledTimes(1);

		later(1);
		answer = { ok: true, provider: 'provider-a', value: { models: [listed('meta/muse-ember')] } };
		const refreshed = await models.models(request);
		expect(listModels).toHaveBeenCalledTimes(2);
		expect(refreshed).toMatchObject({ stale: false, listedAt: clock });
		expect(refreshed?.models.map((model) => model.id)).toEqual(['meta/muse-ember']);
	});

	it('is read from the provider when the owner asks, however fresh the copy', async () => {
		const models = catalogue();
		await models.models(request);
		await models.models({ ...request, refresh: true });
		expect(listModels).toHaveBeenCalledTimes(2);
	});

	it('asks for the sealed key only when the provider has to be read', async () => {
		const sealed = vi.fn(async () => 'sealed:conn-1');
		const models = catalogue();
		await models.models({ ...request, sealed });
		await models.models({ ...request, sealed });
		expect(sealed).toHaveBeenCalledTimes(1);
	});

	it('falls back to the copy it has, marked stale, while the provider is down', async () => {
		const models = catalogue();
		const listedAt = clock;
		await models.models(request);
		later(hours(30));
		answer = { ok: false, error: { code: 'unavailable', message: 'Down.', retryable: true } };

		const fallback = await models.models(request);

		expect(fallback).toMatchObject({ stale: true, listedAt });
		expect(fallback?.models.map((model) => model.id)).toEqual(['anthropic/claude-haiku-5.5']);
	});

	it('is null when the provider is down and nothing is kept', async () => {
		answer = { ok: false, error: { code: 'unavailable', message: 'Down.', retryable: true } };
		expect(await catalogue().models(request)).toBeNull();
		expect(kv.values.size).toBe(0);
	});

	it('treats an answer that is not a list, a provider that throws, or a key that cannot be sealed as down', async () => {
		answer = { ok: true, provider: 'provider-a', value: { data: [] } };
		expect(await catalogue().models(request)).toBeNull();

		listModels.mockRejectedValueOnce(new Error('boom'));
		expect(await catalogue().models(request)).toBeNull();

		expect(await catalogue().models({ ...request, sealed: async () => null })).toBeNull();
	});

	it('still reads the provider when KV cannot be reached, and keeps nothing', async () => {
		kv.broken = true;
		const list = await catalogue().models(request);
		expect(list?.models).toHaveLength(1);
	});

	it('ignores a kept copy it cannot read', async () => {
		kv.values.set('models:v1:conn-1', { value: '{"not":"a list"', ttl: 1 });
		answer = { ok: false, error: { code: 'unavailable', message: 'Down.', retryable: true } };
		expect(await catalogue().models(request)).toBeNull();
	});

	it('is kept per connection', async () => {
		const models = catalogue();
		await models.models(request);
		await models.models({ ...request, connectionId: 'conn-2' });
		expect(listModels).toHaveBeenCalledTimes(2);
	});

	it('is forgotten when its connection is revoked', async () => {
		const models = catalogue();
		await models.models(request);
		await models.forget('conn-1');
		expect(kv.values.size).toBe(0);
	});

	it('keeps its rules where they can be read', () => {
		expect(modelCatalogueRules).toEqual({ freshMs: hours(6), keptSeconds: 7 * 24 * 3_600 });
	});
});
