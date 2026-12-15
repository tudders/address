import { describe, expect, it } from 'vitest';

import { createValidator } from '$lib/shared/validation';
import { toConversationResult } from './mapper';
import { chatConverse } from './operations';

// The executor checks every output against the operation's schema, so a mapping the schema refuses
// would fail every call. These run the real validator over real-shaped OpenRouter responses.
const output = createValidator(chatConverse.output);
const input = createValidator(chatConverse.input);

describe('chat.converse', () => {
	it("carries OpenRouter's usage accounting, including what it charged", () => {
		const result = toConversationResult({
			model: 'anthropic/claude-haiku-5.5',
			choices: [{ message: { content: 'Hello.' } }],
			usage: {
				prompt_tokens: 1_200,
				completion_tokens: 40,
				total_tokens: 1_240,
				cost: 0.000_14,
				prompt_tokens_details: { cached_tokens: 800, cache_write_tokens: 0 }
			}
		});
		expect(result).toEqual({
			text: 'Hello.',
			model: 'anthropic/claude-haiku-5.5',
			usage: {
				inputTokens: 1_200,
				outputTokens: 40,
				cachedInputTokens: 800,
				cacheWriteTokens: 0,
				costUsd: 0.000_14
			}
		});
		expect(output.parse(result).ok).toBe(true);
	});

	it('omits the cost, and still validates, when OpenRouter reports no usage', () => {
		const result = toConversationResult({
			model: 'x/y',
			choices: [{ message: { content: null } }]
		});
		expect(result.usage).toEqual({
			inputTokens: 0,
			outputTokens: 0,
			cachedInputTokens: 0,
			cacheWriteTokens: 0
		});
		expect(output.parse(result).ok).toBe(true);
	});

	it('accepts a conversation and refuses an unknown role', () => {
		const messages = [
			{ role: 'system', content: 'Be brief.' },
			{ role: 'user', content: 'Hi' },
			{ role: 'assistant', content: 'Hello.' },
			{ role: 'user', content: 'Bye' }
		];
		expect(input.parse({ model: 'x/y', messages, maxTokens: 10 }).ok).toBe(true);
		const traced = {
			model: 'x/y',
			messages,
			trace: { agent: 'scout', task: 'reply', cause: 'm-1' },
			price: { inputUsdPerToken: 1e-7, outputUsdPerToken: 5e-7 }
		};
		expect(input.parse(traced).ok).toBe(true);
		expect(input.parse({ ...traced, trace: { ...traced.trace, secret: 'x' } }).ok).toBe(false);
		// `tool` joined the roles in recall R2; an unknown role is still refused.
		expect(input.parse({ model: 'x/y', messages: [{ role: 'function', content: 'x' }] }).ok).toBe(
			false
		);
	});
});
