import { defineOperation } from '../../../domain/integration-operation';

// Typed operations OpenRouter advertises. The input/output JSON Schemas are the public contract: the
// executor validates against them, and dynamic callers expose them as tool schemas.
export const chatComplete = defineOperation({
	id: 'chat.complete',
	capability: 'ai.generate',
	summary: 'Generate a completion for a single chat prompt.',
	input: {
		type: 'object',
		required: ['model', 'prompt'],
		additionalProperties: false,
		properties: {
			model: { type: 'string' },
			prompt: { type: 'string' },
			maxTokens: { type: 'integer', minimum: 1 }
		}
	},
	output: {
		type: 'object',
		required: ['text', 'model'],
		additionalProperties: false,
		properties: {
			text: { type: 'string' },
			model: { type: 'string' }
		}
	}
});

// A conversation turn with usage accounting: the operation a model-routing product (the `thinking`
// module) runs. It takes the whole message list and reports token counts and, when the host returns
// it, what the call cost. Counts are whole tokens; `cachedInputTokens` and `cacheWriteTokens` are
// parts of `inputTokens`, not additions to it.
//
// It is the one operation that streams: a caller that passes `onPartial` gets `text` in pieces over
// OpenRouter's server-sent events, then the same whole output.
export const chatConverse = defineOperation({
	id: 'chat.converse',
	capability: 'ai.generate',
	summary: 'Continue a conversation and report the tokens and cost it used.',
	// The reply's text can be had as it is written (agents stage 8). The executor still validates
	// the whole output below, and holds it to what was streamed.
	streams: 'text',
	input: {
		type: 'object',
		required: ['model', 'messages'],
		additionalProperties: false,
		properties: {
			model: { type: 'string', minLength: 1 },
			messages: {
				type: 'array',
				items: {
					type: 'object',
					required: ['role', 'content'],
					additionalProperties: false,
					properties: {
						role: { type: 'string', enum: ['system', 'user', 'assistant'] },
						content: { type: 'string' }
					}
				}
			},
			maxTokens: { type: 'integer', minimum: 1 },
			// How much a reasoning model may think first. `none` asks for no reasoning; a model that must
			// reason does the least it can. Absent: the model's own default.
			reasoning: { type: 'string', enum: ['none', 'minimal', 'low', 'medium', 'high'] },
			// Labels for the AI Gateway's logs, when the app routes through one. Never secrets.
			trace: {
				type: 'object',
				additionalProperties: false,
				properties: {
					agent: { type: 'string', maxLength: 64 },
					task: { type: 'string', maxLength: 64 },
					cause: { type: 'string', maxLength: 200 }
				}
			},
			// The caller's price for the model, in USD per token: the gateway's own cost record for
			// models it cannot price itself. Sent only when both are given. (No `required` here:
			// Cabidela applies a nested `required` even when the optional parent is absent.)
			price: {
				type: 'object',
				additionalProperties: false,
				properties: {
					inputUsdPerToken: { type: 'number', minimum: 0 },
					outputUsdPerToken: { type: 'number', minimum: 0 }
				}
			}
		}
	},
	output: {
		type: 'object',
		required: ['text', 'model', 'usage'],
		additionalProperties: false,
		properties: {
			text: { type: 'string' },
			model: { type: 'string' },
			// True when the answer stopped at `maxTokens`: incomplete, or empty when reasoning used it all.
			truncated: { type: 'boolean' },
			usage: {
				type: 'object',
				required: ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteTokens'],
				additionalProperties: false,
				properties: {
					inputTokens: { type: 'integer', minimum: 0 },
					outputTokens: { type: 'integer', minimum: 0 },
					cachedInputTokens: { type: 'integer', minimum: 0 },
					cacheWriteTokens: { type: 'integer', minimum: 0 },
					// Omitted when the host did not report what it charged.
					costUsd: { type: 'number', minimum: 0 }
				}
			}
		}
	}
});
