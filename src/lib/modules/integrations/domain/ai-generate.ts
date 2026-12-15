import { defineOperation, type JsonSchema } from './integration-operation';

// The `ai.generate` contract (models stage 1). The capability, not a vendor, owns these two
// operations: every provider that declares `ai.generate` puts exactly these definitions in its
// manifest (`validateProviderContract` holds it to that), so a product that runs them never knows
// which provider answered.
//
// Cabidela caveat, everywhere below: a nested `required` is applied even when its optional parent
// is absent, so an optional object here never carries one. A `required` inside the items of an array
// is fine (it applies to each item that exists), and so is one under a required parent. And an open
// object nested under `additionalProperties: false` must say `additionalProperties: true`: Cabidela
// rejects the properties of a bare `{ type: 'object' }` there. Cabidela also refuses an empty object
// as a property's value under `additionalProperties: false` unless the property is wrapped in
// `allOf`, and it does not check the items of an array of strings (an `enum` there is a note to the
// reader, not a check).

/** How much a model may think before it answers, least first. */
export const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export function isEffort(value: unknown): value is Effort {
	return typeof value === 'string' && (EFFORTS as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------------------------
// chat.converse

/**
 * One message of a conversation (recall R2, seam 1: the `tool` role). An assistant message may carry
 * the tool calls the model made; a `tool` message answers one of those calls by its id.
 */
export type ConverseMessage =
	| { role: 'system' | 'user'; content: string }
	/** `content` may be '' when the model only called tools. */
	| { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
	/** The answer to one tool call, by the call's id. */
	| { role: 'tool'; toolCallId: string; content: string };

export type ConverseRole = ConverseMessage['role'];

/** A tool the model may call. `parameters` is a JSON Schema for its arguments. */
export type ConverseTool = {
	name: string;
	description?: string;
	parameters: Record<string, unknown>;
};

export type ToolChoice = 'auto' | 'none' | 'required' | { name: string };

export type ConverseInput = {
	model: string;
	messages: readonly ConverseMessage[];
	maxTokens?: number;
	/** Absent: the model's own default. `none` asks for no reasoning. */
	reasoning?: Effort;
	/** Labels for the host's logs (an AI gateway, when the app routes through one). Never secrets. */
	trace?: { agent?: string; task?: string; cause?: string };
	/** The caller's price for the model, in USD per token, for a host that cannot price it itself. */
	price?: { inputUsdPerToken?: number; outputUsdPerToken?: number };
	tools?: readonly ConverseTool[];
	toolChoice?: ToolChoice;
	/**
	 * Search is offered: the model decides whether to search, and how often (recall R2, decision 4).
	 * A provider never searches before every answer on its own account, and sets no cap on searches.
	 * `maxResults` bounds the results of each search when given; absent, the provider's default.
	 */
	webSearch?: { maxResults?: number };
};

export type ToolCall = { id: string; name: string; arguments: string };
export type Citation = { url: string; title?: string };

/**
 * Why a conversation cannot be sent, or null (recall R2, seam 1). `toolCalls` only on `assistant`;
 * `toolCallId` only, and always, on `tool`. The tool messages right after an assistant message with
 * calls answer those calls, each once, before any other role; no tool message answers anything
 * else. Cabidela cannot say "required when role is tool", so a provider runs this first and answers
 * `invalid-request` (never a network call) when it fails.
 */
export function checkConversation(messages: readonly ConverseMessage[]): string | null {
	// The calls of the last assistant message that made some, not yet answered.
	let waiting: Set<string> | null = null;
	for (const message of messages) {
		const loose = message as { toolCalls?: unknown; toolCallId?: unknown };
		if (message.role !== 'assistant' && loose.toolCalls !== undefined) {
			return 'Tool calls belong to only an assistant message.';
		}
		if (message.role !== 'tool' && loose.toolCallId !== undefined) {
			return 'A tool call id belongs to only a tool message.';
		}
		if (message.role === 'tool') {
			if (typeof message.toolCallId !== 'string' || !message.toolCallId) {
				return 'A tool message needs the id of the call it answers.';
			}
			if (!waiting?.has(message.toolCallId)) {
				return `The tool message for "${message.toolCallId}" answers no call waiting for one; each call is answered once.`;
			}
			waiting.delete(message.toolCallId);
			continue;
		}
		if (waiting && waiting.size > 0) {
			return 'Every tool call is answered before any other message.';
		}
		waiting = null;
		if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
			const ids = message.toolCalls.map((call) => call.id);
			waiting = new Set(ids);
			if (waiting.size !== ids.length) return 'Each tool call in a message has one id of its own.';
		}
	}
	if (waiting && waiting.size > 0) return 'Every tool call is answered before any other message.';
	return null;
}

export type ConverseOutput = {
	text: string;
	model: string;
	/** Present, and true, when the answer stopped at `maxTokens`: it is incomplete or empty. */
	truncated?: boolean;
	toolCalls?: ToolCall[];
	citations?: Citation[];
	usage: {
		inputTokens: number;
		outputTokens: number;
		cachedInputTokens: number;
		cacheWriteTokens: number;
		/** Omitted when the host did not report what it charged. */
		costUsd?: number;
		/** Web searches the call made, when the host reports them. */
		searches?: number;
	};
};

/** One call the model made: in the output, and on an assistant message sent back (recall R2). */
const toolCallSchema: JsonSchema = {
	type: 'object',
	required: ['id', 'name', 'arguments'],
	additionalProperties: false,
	properties: {
		id: { type: 'string' },
		name: { type: 'string' },
		// The arguments as the model wrote them: a JSON string, not yet checked.
		arguments: { type: 'string' }
	}
};

const toolSchema: JsonSchema = {
	type: 'object',
	required: ['name', 'parameters'],
	additionalProperties: false,
	properties: {
		name: { type: 'string', minLength: 1, maxLength: 64 },
		description: { type: 'string' },
		// A JSON Schema for the tool's arguments: any object.
		parameters: { type: 'object', additionalProperties: true }
	}
};

/**
 * A conversation turn with usage accounting: the operation a model-routing product (the `thinking`
 * module) runs. It takes the whole message list and reports token counts and, when the host returns
 * it, what the call cost. Counts are whole tokens; `cachedInputTokens` and `cacheWriteTokens` are
 * parts of `inputTokens`, not additions to it.
 *
 * It is the one operation that streams: a caller that passes `onPartial` gets `text` in pieces, then
 * the same whole output.
 */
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
			// Recall R2: an assistant message may carry its calls, and a `tool` message answers one by
			// id. Which fields go with which role is `checkConversation`'s, which each provider runs.
			messages: {
				type: 'array',
				items: {
					type: 'object',
					required: ['role', 'content'],
					additionalProperties: false,
					properties: {
						role: { type: 'string', enum: ['system', 'user', 'assistant', 'tool'] },
						content: { type: 'string' },
						toolCalls: { type: 'array', items: toolCallSchema },
						toolCallId: { type: 'string', minLength: 1, maxLength: 128 }
					}
				}
			},
			maxTokens: { type: 'integer', minimum: 1 },
			// How much a reasoning model may think first. `none` asks for no reasoning. Absent: the
			// model's own default. The caller fits it to what the model's list entry accepts.
			reasoning: { type: 'string', enum: [...EFFORTS] },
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
			// models it cannot price itself. Sent only when both are given.
			price: {
				type: 'object',
				additionalProperties: false,
				properties: {
					inputUsdPerToken: { type: 'number', minimum: 0 },
					outputUsdPerToken: { type: 'number', minimum: 0 }
				}
			},
			// Tools the model may call; its calls come back as `toolCalls`, and their answers go back as
			// `tool` messages (recall R2).
			tools: { type: 'array', items: toolSchema },
			toolChoice: {
				oneOf: [
					{ type: 'string', enum: ['auto', 'none', 'required'] },
					{
						type: 'object',
						additionalProperties: false,
						properties: { name: { type: 'string', minLength: 1 } }
					}
				]
			},
			// `allOf` around it only so `{}` (search, with the provider's defaults) is accepted: Cabidela
			// refuses an empty object as a property's value under `additionalProperties: false`.
			webSearch: {
				allOf: [
					{
						type: 'object',
						additionalProperties: false,
						properties: { maxResults: { type: 'integer', minimum: 1, maximum: 25 } }
					}
				]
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
			toolCalls: { type: 'array', items: toolCallSchema },
			citations: {
				type: 'array',
				items: {
					type: 'object',
					required: ['url'],
					additionalProperties: false,
					properties: { url: { type: 'string' }, title: { type: 'string' } }
				}
			},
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
					costUsd: { type: 'number', minimum: 0 },
					// Web searches made, when the host reports them.
					searches: { type: 'integer', minimum: 0 }
				}
			}
		}
	}
});

// ---------------------------------------------------------------------------------------------
// models.list

/**
 * One model a provider can converse with, in the app's terms. A field the provider does not give is
 * absent, never guessed or zeroed. `source` is the provider's own entry, unchanged: the app's terms
 * may lag what the provider describes, and nothing is lost when they do. Product logic never reads it.
 */
export type ListedModel = {
	/** As the provider serves it. */
	id: string;
	/** The dated id behind an alias or slug. */
	version?: string;
	/** Without the maker prefix ("Claude Haiku 5.5"). */
	name: string;
	/** "anthropic" */
	maker: string;
	description?: string;
	/** ISO date. */
	released?: string;
	/** ISO date, when the provider has announced one. */
	retires?: string;
	/** ISO date, or as the provider gives it. */
	knowledgeCutoff?: string;
	openWeights?: boolean;
	limits: { contextWindow: number; maxOutputTokens?: number; perRequest?: Record<string, number> };
	/** `text`, `image`, `audio`, `video`, `file`. */
	modalities: { input: string[]; output: string[] };
	tools: { supported: boolean; forced?: boolean; parallel?: boolean; strict?: boolean };
	search: { supported: boolean; options?: boolean };
	reasoning: {
		supported: boolean;
		/** Reasoning cannot be turned off. */
		mandatory?: boolean;
		/** Least first. */
		efforts?: Effort[];
		defaultEffort?: Effort;
		/** Its reasoning text can be returned. */
		returnsText?: boolean;
	};
	structure: { schema: boolean; json: boolean };
	/** temperature, top_p, top_k, min_p, seed, frequency_penalty, presence_penalty, stop, logprobs… */
	sampling: string[];
	/** USD per million tokens unless named otherwise. */
	prices: {
		input: number;
		output: number;
		cachedInput?: number;
		cacheWrite?: number;
		cacheWrite1h?: number;
		reasoning?: number;
		audioIn?: number;
		audioOut?: number;
		imageIn?: number;
		imageOut?: number;
		perRequestUsd?: number;
		perSearchUsd?: number;
		/** Prices once the prompt is longer than `aboveInputTokens`. */
		longContext?: {
			aboveInputTokens: number;
			input: number;
			output: number;
			cachedInput?: number;
			cacheWrite?: number;
		};
	};
	moderated?: boolean;
	/** The provider's published benchmarks. `general` marks its one overall quality figure. */
	evidence: {
		source: string;
		name: string;
		value: number;
		rank?: number;
		category?: string;
		general?: boolean;
	}[];
	source: unknown;
};

export type ModelsListOutput = { models: ListedModel[] };

const price = { type: 'number', minimum: 0 };
const count = { type: 'integer', minimum: 0 };
const flag = { type: 'boolean' };
const words = { type: 'array', items: { type: 'string' } };

const listedModelSchema: JsonSchema = {
	type: 'object',
	required: [
		'id',
		'name',
		'maker',
		'limits',
		'modalities',
		'tools',
		'search',
		'reasoning',
		'structure',
		'sampling',
		'prices',
		'evidence',
		'source'
	],
	additionalProperties: false,
	properties: {
		id: { type: 'string', minLength: 1 },
		version: { type: 'string' },
		name: { type: 'string' },
		maker: { type: 'string' },
		description: { type: 'string' },
		released: { type: 'string' },
		retires: { type: 'string' },
		knowledgeCutoff: { type: 'string' },
		openWeights: flag,
		limits: {
			type: 'object',
			required: ['contextWindow'],
			additionalProperties: false,
			properties: {
				contextWindow: count,
				maxOutputTokens: count,
				perRequest: { type: 'object', additionalProperties: { type: 'number' } }
			}
		},
		modalities: {
			type: 'object',
			required: ['input', 'output'],
			additionalProperties: false,
			properties: { input: words, output: words }
		},
		tools: {
			type: 'object',
			required: ['supported'],
			additionalProperties: false,
			properties: { supported: flag, forced: flag, parallel: flag, strict: flag }
		},
		search: {
			type: 'object',
			required: ['supported'],
			additionalProperties: false,
			properties: { supported: flag, options: flag }
		},
		reasoning: {
			type: 'object',
			required: ['supported'],
			additionalProperties: false,
			properties: {
				supported: flag,
				mandatory: flag,
				efforts: { type: 'array', items: { type: 'string', enum: [...EFFORTS] } },
				defaultEffort: { type: 'string', enum: [...EFFORTS] },
				returnsText: flag
			}
		},
		structure: {
			type: 'object',
			required: ['schema', 'json'],
			additionalProperties: false,
			properties: { schema: flag, json: flag }
		},
		sampling: words,
		prices: {
			type: 'object',
			required: ['input', 'output'],
			additionalProperties: false,
			properties: {
				input: price,
				output: price,
				cachedInput: price,
				cacheWrite: price,
				cacheWrite1h: price,
				reasoning: price,
				audioIn: price,
				audioOut: price,
				imageIn: price,
				imageOut: price,
				perRequestUsd: price,
				perSearchUsd: price,
				// Optional: no `required` inside (the Cabidela caveat above).
				longContext: {
					type: 'object',
					additionalProperties: false,
					properties: {
						aboveInputTokens: count,
						input: price,
						output: price,
						cachedInput: price,
						cacheWrite: price
					}
				}
			}
		},
		moderated: flag,
		evidence: {
			type: 'array',
			items: {
				type: 'object',
				required: ['source', 'name', 'value'],
				additionalProperties: false,
				properties: {
					source: { type: 'string' },
					name: { type: 'string' },
					value: { type: 'number' },
					rank: { type: 'integer' },
					category: { type: 'string' },
					general: flag
				}
			}
		},
		// The provider's own entry, unchanged: any JSON value.
		source: {}
	}
};

/**
 * Every model the provider can converse with (`chat.converse`), in full. The provider does not apply
 * the app's selection rule: a product filters the list for what it needs.
 */
export const modelsList = defineOperation({
	id: 'models.list',
	capability: 'ai.generate',
	summary: 'List the models this account can converse with, with their capabilities and prices.',
	input: { type: 'object', additionalProperties: false, properties: {} },
	output: {
		type: 'object',
		required: ['models'],
		additionalProperties: false,
		properties: { models: { type: 'array', items: listedModelSchema } }
	}
});

/** The operations a provider declaring `ai.generate` must declare, exactly as defined here. */
export const aiGenerateOperations = [chatConverse, modelsList] as const;
