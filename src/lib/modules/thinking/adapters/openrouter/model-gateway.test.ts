import { describe, expect, it, vi } from 'vitest';

import { createOpenRouterCatalogue, models, recommended } from './catalogue';
import { createOpenRouterGateway, type OpenRouterConnections } from './model-gateway';

const catalogue = createOpenRouterCatalogue();
const haiku = catalogue.find('anthropic/claude-haiku-5.5')!;

function connections(
	result: Awaited<ReturnType<OpenRouterConnections['converse']>>,
	connectionId: string | null = 'conn-1'
) {
	return {
		find: vi.fn(async () => connectionId),
		converse: vi.fn(async () => result)
	} satisfies OpenRouterConnections;
}

const request = {
	organizationId: 'org-1',
	trace: { agent: 'scout', task: 'reply', causeId: 'message-1' },
	model: haiku,
	messages: [{ role: 'user' as const, content: 'hello' }],
	maxOutputTokens: 1_024,
	requestId: 'r-1'
};

describe('the OpenRouter gateway', () => {
	it("runs chat.converse through the organisation's connection and keeps OpenRouter's cost", async () => {
		const wire = connections({
			ok: true,
			value: {
				text: 'Hi.',
				model: 'anthropic/claude-haiku-5.5',
				usage: {
					inputTokens: 12,
					outputTokens: 3,
					cachedInputTokens: 0,
					cacheWriteTokens: 0,
					costUsd: 0.000_002_7
				}
			}
		});
		const gateway = createOpenRouterGateway(wire);

		expect(await gateway.connected('org-1')).toBe(true);
		const answer = await gateway.complete(request);

		expect(answer).toEqual({
			ok: true,
			text: 'Hi.',
			tokens: { inputTokens: 12, outputTokens: 3, cachedInputTokens: 0, cacheWriteTokens: 0 },
			reportedCostMicroUsd: 3,
			servedBy: 'anthropic/claude-haiku-5.5'
		});
		expect(wire.converse).toHaveBeenCalledWith(
			expect.objectContaining({
				connectionId: 'conn-1',
				model: haiku.id,
				maxTokens: 1_024,
				// Labels for the AI Gateway's logs, and the catalogue's price as USD per token.
				trace: { agent: 'scout', task: 'reply', cause: 'message-1' },
				price: { inputUsdPerToken: 0.000_000_1, outputUsdPerToken: 0.000_000_5 }
			})
		);
		// `connected` and `complete` share one lookup.
		expect(wire.find).toHaveBeenCalledTimes(1);
	});

	it('leaves the cost to the catalogue when OpenRouter reports none', async () => {
		const gateway = createOpenRouterGateway(
			connections({
				ok: true,
				value: {
					text: 'Hi.',
					model: haiku.id,
					usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, cacheWriteTokens: 0 }
				}
			})
		);
		expect(await gateway.complete(request)).toMatchObject({ ok: true, reportedCostMicroUsd: null });
	});

	it('says there is no key when the organisation has no OpenRouter connection', async () => {
		const wire = connections({ ok: true, value: {} }, null);
		const gateway = createOpenRouterGateway(wire);
		expect(await gateway.connected('org-1')).toBe(false);
		expect(await gateway.complete(request)).toMatchObject({ ok: false, kind: 'no_key' });
		expect(wire.converse).not.toHaveBeenCalled();
	});

	it.each([
		['authentication', 'key_rejected'],
		['rate-limited', 'rate_limited'],
		['unavailable', 'unavailable'],
		['invalid-request', 'rejected'],
		['blocked', 'screened'],
		['provider-error', 'error']
	])('translates an integrations %s failure into %s', async (code, kind) => {
		const gateway = createOpenRouterGateway(
			connections({ ok: false, error: { code, message: 'nope', retryable: false } })
		);
		expect(await gateway.complete(request)).toMatchObject({ ok: false, kind });
	});
});

describe('the OpenRouter catalogue', () => {
	it('can price every model it recommends', () => {
		for (const chain of Object.values(recommended)) {
			for (const id of chain) expect(catalogue.find(id), id).toBeDefined();
		}
		expect(recommended.reply?.length).toBeGreaterThan(0);
	});

	it('quotes prices as micro-USD per million tokens', () => {
		expect(haiku.pricing).toMatchObject({ input: 100_000, output: 500_000, cachedInput: 10_000 });
		expect(new Set(models.map((model) => model.id)).size).toBe(models.length);
	});
});
