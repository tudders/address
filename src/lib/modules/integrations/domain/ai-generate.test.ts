import { describe, expect, it } from 'vitest';

import { createValidator } from '$lib/shared/validation';
import {
	EFFORTS,
	chatConverse,
	modelsList,
	type ConverseOutput,
	type ListedModel
} from './ai-generate';

// The shared `ai.generate` schemas, as the executor applies them (Cabidela). These are what every
// provider's input is checked against and every provider's output must pass.

const converseIn = createValidator(chatConverse.input);
const converseOut = createValidator(chatConverse.output);
const listIn = createValidator(modelsList.input);
const listOut = createValidator(modelsList.output);

const messages = [{ role: 'user', content: 'What changed?' }];

describe('chat.converse input', () => {
	it('takes what it always took', () => {
		expect(
			converseIn.parse({
				model: 'anthropic/claude-haiku-5.5',
				messages,
				maxTokens: 512,
				reasoning: 'low',
				trace: { agent: 'scout', task: 'reply' },
				price: { inputUsdPerToken: 1e-7, outputUsdPerToken: 5e-7 }
			}).ok
		).toBe(true);
	});

	it('takes every effort, xhigh and max included, and nothing else', () => {
		for (const reasoning of EFFORTS) {
			expect(converseIn.parse({ model: 'm', messages, reasoning }).ok).toBe(true);
		}
		expect(converseIn.parse({ model: 'm', messages, reasoning: 'maximum' }).ok).toBe(false);
	});

	it('takes tools with a JSON Schema for their arguments', () => {
		const tools = [
			{
				name: 'lookup_course',
				description: 'Find a course by name.',
				parameters: {
					type: 'object',
					required: ['name'],
					properties: { name: { type: 'string' }, year: { type: 'integer' } }
				}
			}
		];
		expect(converseIn.parse({ model: 'm', messages, tools }).ok).toBe(true);
		const bare = [{ name: 'now', parameters: { type: 'object', properties: {} } }];
		expect(converseIn.parse({ model: 'm', messages, tools: bare }).ok).toBe(true);
		expect(converseIn.parse({ model: 'm', messages, tools: [{ name: 'x' }] }).ok).toBe(false);
		expect(
			converseIn.parse({ model: 'm', messages, tools: [{ name: '', parameters: {} }] }).ok
		).toBe(false);
	});

	it('takes a tool choice by word or by name', () => {
		for (const toolChoice of ['auto', 'none', 'required', { name: 'lookup_course' }]) {
			expect(converseIn.parse({ model: 'm', messages, toolChoice }).ok).toBe(true);
		}
		expect(converseIn.parse({ model: 'm', messages, toolChoice: 'always' }).ok).toBe(false);
		expect(
			converseIn.parse({ model: 'm', messages, toolChoice: { name: 'x', strict: true } }).ok
		).toBe(false);
	});

	it('takes a web search, with or without a cap on results', () => {
		expect(converseIn.parse({ model: 'm', messages, webSearch: {} }).ok).toBe(true);
		expect(converseIn.parse({ model: 'm', messages, webSearch: { maxResults: 3 } }).ok).toBe(true);
		expect(converseIn.parse({ model: 'm', messages, webSearch: { maxResults: 0 } }).ok).toBe(false);
	});
});

describe('chat.converse output', () => {
	const usage = { inputTokens: 10, outputTokens: 2, cachedInputTokens: 0, cacheWriteTokens: 0 };

	it('carries tool calls, citations, and the searches made', () => {
		const output: ConverseOutput = {
			text: '',
			model: 'm',
			toolCalls: [{ id: 'call_1', name: 'lookup_course', arguments: '{"name":"Maths"}' }],
			citations: [{ url: 'https://example.org/a', title: 'A' }, { url: 'https://example.org/b' }],
			usage: { ...usage, costUsd: 0.01, searches: 1 }
		};
		expect(converseOut.parse(output).ok).toBe(true);
	});

	it('still validates the plain answer it always gave', () => {
		expect(converseOut.parse({ text: 'Hi', model: 'm', usage }).ok).toBe(true);
	});

	it('refuses a tool call without its arguments', () => {
		expect(
			converseOut.parse({ text: '', model: 'm', toolCalls: [{ id: 'c', name: 'n' }], usage }).ok
		).toBe(false);
	});
});

describe('models.list', () => {
	const model: ListedModel = {
		id: 'anthropic/claude-haiku-5.5',
		version: 'anthropic/claude-haiku-5.5-20261007',
		name: 'Claude Haiku 5.5',
		maker: 'anthropic',
		released: '2026-10-07',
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
			perSearchUsd: 0.01,
			longContext: { aboveInputTokens: 100_000, input: 0.5, output: 2.5 }
		},
		moderated: true,
		evidence: [
			{ source: 'Artificial Analysis', name: 'Intelligence index', value: 37, general: true },
			{ source: 'Design Arena', name: 'models', category: 'svg', value: 1262, rank: 30 }
		],
		source: { id: 'anthropic/claude-haiku-5.5', anything: [1, { nested: null }] }
	};

	it('takes an empty object and nothing else', () => {
		expect(listIn.parse({}).ok).toBe(true);
		expect(listIn.parse({ maker: 'anthropic' }).ok).toBe(false);
	});

	it('lists models in full, with the provider entry riding along as it came', () => {
		expect(listOut.parse({ models: [model] }).ok).toBe(true);
		expect(listOut.parse({ models: [] }).ok).toBe(true);
	});

	it('leaves out what the provider did not give, rather than zeroing it', () => {
		const sparse: ListedModel = {
			id: 'x/y',
			name: 'Y',
			maker: 'x',
			limits: { contextWindow: 8_192 },
			modalities: { input: ['text'], output: ['text'] },
			tools: { supported: false },
			search: { supported: false },
			reasoning: { supported: false },
			structure: { schema: false, json: false },
			sampling: [],
			prices: { input: 0, output: 0 },
			evidence: [],
			source: null
		};
		expect(listOut.parse({ models: [sparse] }).ok).toBe(true);
	});

	it('refuses a model without a price, or with a default effort it does not know', () => {
		const unpriced: Partial<ListedModel> = { ...model };
		delete unpriced.prices;
		expect(listOut.parse({ models: [unpriced] }).ok).toBe(false);
		expect(
			listOut.parse({
				models: [{ ...model, reasoning: { supported: true, defaultEffort: 'turbo' } }]
			}).ok
		).toBe(false);
	});
});
