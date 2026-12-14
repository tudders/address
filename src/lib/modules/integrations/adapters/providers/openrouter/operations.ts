import { defineOperation } from '../../../domain/integration-operation';

// Typed operations OpenRouter advertises beyond the shared `ai.generate` contract. The input/output JSON Schemas are the public contract: the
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

// `chat.converse` and `models.list` are the `ai.generate` contract, which the capability owns
// (models stage 1): OpenRouter declares them exactly as `domain/ai-generate.ts` defines them.
export { chatConverse, modelsList } from '../../../domain/ai-generate';
