// Workers-safe HTTP transport and vendor DTOs for OpenRouter. Everything vendor-shaped stays inside
// this file; nothing here leaks past the mapper. A small Fetch client is preferred over an SDK so it
// runs on the Workers runtime unchanged.
//
// The call goes straight to OpenRouter, or through Cloudflare AI Gateway when the app configures one
// (`gatewayRoute`). Through the gateway, the tenant's OpenRouter key still travels as the request's
// own `Authorization` (a per-request key beats any key stored in the gateway, so the tenant pays),
// the app's gateway token as `cf-aig-authorization`, and `cf-aig-no-wholesale` so a call can never
// fall back to Cloudflare's own billing.

export type OpenRouterRole = 'system' | 'user' | 'assistant' | 'tool';

/** A message as OpenRouter takes it (recall R2: assistant tool calls, and the `tool` role). */
export type OpenRouterMessage =
	| { role: 'system' | 'user'; content: string }
	| {
			role: 'assistant';
			content: string | null;
			tool_calls?: readonly {
				id: string;
				type: 'function';
				function: { name: string; arguments: string };
			}[];
	  }
	| { role: 'tool'; tool_call_id: string; content: string };

export type OpenRouterFunctionTool = {
	type: 'function';
	function: { name: string; description?: string; parameters: Record<string, unknown> };
};

/**
 * OpenRouter's web search server tool (recall R2, decision 4): offered in `tools`, it lets the model
 * decide whether to search, and how often; OpenRouter runs each search and puts the results in the
 * model's context. `engine: 'native'` asks for the model's own search. No `max_uses`: Sam's ruling is
 * no cap but the agent's budget and the turn's steps.
 */
export type OpenRouterWebSearchTool = {
	type: 'openrouter:web_search';
	parameters: { engine: 'native'; max_results?: number };
};

export type OpenRouterTool = OpenRouterFunctionTool | OpenRouterWebSearchTool;

export type OpenRouterToolChoice =
	'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };

export type OpenRouterChatRequest = {
	model: string;
	messages: readonly OpenRouterMessage[];
	max_tokens?: number;
	/**
	 * How much a reasoning model thinks before it answers. `none` turns reasoning off where the model
	 * allows it; a model whose reasoning is mandatory refuses `none` with a 400.
	 */
	reasoning?: { effort: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' };
	tools?: readonly OpenRouterTool[];
	tool_choice?: OpenRouterToolChoice;
	/**
	 * Usage accounting: asks OpenRouter to report token counts (including cached prompt tokens) and
	 * the cost it charged, in credits (USD), on the response.
	 */
	usage?: { include: boolean };
	/** Server-sent events instead of one JSON body. Set by `chatStream` only. */
	stream?: boolean;
};

export type OpenRouterUsage = {
	prompt_tokens?: number;
	completion_tokens?: number;
	total_tokens?: number;
	/** What OpenRouter charged for the call, in credits (USD). Present with usage accounting. */
	cost?: number;
	prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
	/** Server-side tools OpenRouter ran for the call: `web_search_requests` counts searches. */
	server_tool_use_details?: { web_search_requests?: number };
	/** The same count in Anthropic's own words, should a response carry it that way. */
	server_tool_use?: { web_search_requests?: number };
};

/** A call the model made. `arguments` is the JSON string the model wrote. */
export type OpenRouterToolCall = {
	id?: string;
	type?: string;
	function?: { name?: string; arguments?: string | Record<string, unknown> };
};

/** A source the answer drew on, when the model searched. */
export type OpenRouterAnnotation = {
	type?: string;
	url_citation?: { url?: string; title?: string; content?: string };
};

export type OpenRouterChatResponse = {
	model: string;
	choices: readonly {
		message: {
			content: string | null;
			tool_calls?: readonly OpenRouterToolCall[];
			annotations?: readonly OpenRouterAnnotation[];
		};
		/**
		 * `length`: the answer stopped at `max_tokens`, so it is cut off (or empty: reasoning used it
		 * all). `tool_calls`: it stopped to call tools.
		 */
		finish_reason?: string | null;
	}[];
	usage?: OpenRouterUsage;
};

/**
 * One `data:` event of a streamed completion. Content arrives in `choices[0].delta.content`; the
 * last chunk before `[DONE]` carries `usage` (with usage accounting on) and usually no choices. A
 * failure after the stream began arrives as `error`, on a response that was already `200`.
 */
export type OpenRouterStreamChunk = {
	model?: string;
	choices?: readonly {
		delta?: {
			content?: string | null;
			/** Tool calls in pieces: the first piece of each (by `index`) has its id and name. */
			tool_calls?: readonly (OpenRouterToolCall & { index?: number })[];
			annotations?: readonly OpenRouterAnnotation[];
		};
		finish_reason?: string | null;
	}[];
	usage?: OpenRouterUsage;
	error?: { code?: number | string; message?: string };
};

/**
 * One entry of `GET /models`, as OpenRouter publishes it (2026-12-14). Every field may be null or
 * missing; the mapper reads only what it can trust and keeps the entry whole as the model's `source`.
 * Prices are USD per token (per search, per request, per image where named), as decimal strings.
 */
export type OpenRouterModel = {
	id?: string;
	canonical_slug?: string | null;
	alias_target?: { slug?: string; name?: string } | null;
	name?: string | null;
	created?: number | null;
	description?: string | null;
	knowledge_cutoff?: string | null;
	expiration_date?: string | null;
	is_open_weight?: boolean | null;
	context_length?: number | null;
	architecture?: { input_modalities?: string[] | null; output_modalities?: string[] | null } | null;
	pricing?: Record<string, unknown> | null;
	top_provider?: {
		context_length?: number | null;
		max_completion_tokens?: number | null;
		is_moderated?: boolean | null;
	} | null;
	per_request_limits?: Record<string, unknown> | null;
	supported_parameters?: string[] | null;
	endpoints?: string[] | null;
	reasoning?: {
		mandatory?: boolean | null;
		default_enabled?: boolean | null;
		supported_efforts?: string[] | null;
		default_effort?: string | null;
	} | null;
	benchmarks?: {
		artificial_analysis?: Record<string, number | null> | null;
		design_arena?:
			| { arena?: string; category?: string; elo?: number; win_rate?: number; rank?: number }[]
			| null;
	} | null;
};

export type OpenRouterModelList = { data: OpenRouterModel[] };

export class OpenRouterHttpError extends Error {
	constructor(
		readonly status: number,
		readonly detail: string,
		/** The AI Gateway's own error code, when the gateway (not OpenRouter) answered. */
		readonly gatewayCode: number | null = null
	) {
		super(`OpenRouter HTTP ${status}`);
		this.name = 'OpenRouterHttpError';
	}
}

/** AI Gateway error codes this client acts on. */
export const gatewayCodes = {
	/** Guardrails blocked the prompt. */
	promptBlocked: 2016,
	/** Guardrails blocked the model's response. */
	responseBlocked: 2017,
	/** The gateway rejected the app's `cf-aig-authorization` token. */
	unauthorized: 2009
} as const;

const directBase = 'https://openrouter.ai/api/v1';

/** Where a call goes, and the gateway token when it goes through AI Gateway. */
export type OpenRouterRoute =
	{ via: 'direct'; base: string } | { via: 'gateway'; base: string; token: string };

/**
 * The route the app configured. Through the gateway only when the account, the gateway, and its
 * token are all set; otherwise straight to OpenRouter (local runs, or before the gateway exists).
 */
export function gatewayRoute(setting: (key: string) => string | undefined): OpenRouterRoute {
	const account = setting('CF_ACCOUNT_ID')?.trim();
	const gateway = setting('AI_GATEWAY_ID')?.trim();
	const token = setting('AI_GATEWAY_TOKEN')?.trim();
	if (!account || !gateway || !token) return { via: 'direct', base: directBase };
	const base =
		setting('AI_GATEWAY_BASE_URL')?.trim() ||
		`https://gateway.ai.cloudflare.com/v1/${encodeURIComponent(account)}/${encodeURIComponent(gateway)}/openrouter`;
	return { via: 'gateway', base: base.replace(/\/+$/, ''), token };
}

/** What the gateway is told about a call, for its logs and its own cost record. */
export type GatewayExtras = {
	/** Flat labels for `cf-aig-metadata`: at most ten, strings, numbers, or booleans. */
	metadata?: Readonly<Record<string, string | number | boolean>>;
	/** USD per token, for models the gateway cannot price itself (`cf-aig-custom-cost`). */
	customCost?: { perTokenIn: number; perTokenOut: number };
};

/** The gateway's error code in a response body, if it has one. */
function gatewayCodeIn(body: string): number | null {
	try {
		const parsed = JSON.parse(body) as { error?: unknown; errors?: unknown };
		const list = [parsed.error, parsed.errors].flatMap((entry) =>
			Array.isArray(entry) ? entry : entry ? [entry] : []
		);
		for (const entry of list) {
			const code = (entry as { code?: unknown }).code;
			if (typeof code === 'number') return code;
		}
	} catch {
		// Not JSON: not the gateway's error shape.
	}
	return null;
}

export class OpenRouterClient {
	constructor(
		private readonly apiKey: string,
		private readonly signal?: AbortSignal,
		private readonly route: OpenRouterRoute = { via: 'direct', base: directBase }
	) {}

	private headers(extras: GatewayExtras): Record<string, string> {
		const headers: Record<string, string> = {
			authorization: `Bearer ${this.apiKey}`,
			'content-type': 'application/json'
		};
		if (this.route.via !== 'gateway') return headers;

		headers['cf-aig-authorization'] = `Bearer ${this.route.token}`;
		// The owner pays: never let the gateway bill the call to Cloudflare credits instead.
		headers['cf-aig-no-wholesale'] = 'true';
		if (extras.metadata) {
			const entries = Object.entries(extras.metadata).slice(0, 10);
			if (entries.length > 0)
				headers['cf-aig-metadata'] = JSON.stringify(Object.fromEntries(entries));
		}
		if (extras.customCost) {
			headers['cf-aig-custom-cost'] = JSON.stringify({
				per_token_in: extras.customCost.perTokenIn,
				per_token_out: extras.customCost.perTokenOut
			});
		}
		return headers;
	}

	private async post(request: OpenRouterChatRequest, extras: GatewayExtras): Promise<Response> {
		const response = await fetch(`${this.route.base}/chat/completions`, {
			method: 'POST',
			headers: this.headers(extras),
			body: JSON.stringify(request),
			signal: this.signal
		});

		if (!response.ok) {
			const detail = await response.text().catch(() => '');
			const code = this.route.via === 'gateway' ? gatewayCodeIn(detail) : null;
			throw new OpenRouterHttpError(response.status, detail, code);
		}
		return response;
	}

	/**
	 * OpenRouter's model list (`GET /models`). Always straight to OpenRouter, even when chat goes
	 * through AI Gateway: the list is catalogue metadata, not an inference call, so there is nothing
	 * for the gateway to log, cache, guard, or price, and its OpenRouter provider documents only
	 * chat completions. The tenant's key travels as it does for chat; the endpoint itself needs none.
	 */
	async listModels(): Promise<OpenRouterModelList> {
		const response = await fetch(`${directBase}/models`, {
			method: 'GET',
			headers: { authorization: `Bearer ${this.apiKey}` },
			signal: this.signal
		});
		if (!response.ok) {
			throw new OpenRouterHttpError(response.status, await response.text().catch(() => ''));
		}
		const body = (await response.json()) as { data?: unknown };
		if (!Array.isArray(body?.data)) {
			throw new Error('OpenRouter sent a model list that could not be read.');
		}
		return { data: body.data as OpenRouterModel[] };
	}

	async chatComplete(
		request: OpenRouterChatRequest,
		extras: GatewayExtras = {}
	): Promise<OpenRouterChatResponse> {
		return (await (await this.post(request, extras)).json()) as OpenRouterChatResponse;
	}

	/**
	 * The same call, streamed (agents stage 8): `onDelta` gets each piece of the answer's text as it
	 * arrives, and the promise resolves to the whole response in `chatComplete`'s shape, its text the
	 * pieces joined. Anything that goes wrong after the first piece throws, exactly as before it: a
	 * caller must treat what `onDelta` saw as provisional until this resolves.
	 *
	 * A path that buffers the stream (AI Gateway with Guardrails on) answers one JSON body instead;
	 * that is read as it always was, and `onDelta` gets the text in one piece.
	 */
	async chatStream(
		request: OpenRouterChatRequest,
		extras: GatewayExtras,
		onDelta: (delta: string) => void
	): Promise<OpenRouterChatResponse> {
		const response = await this.post({ ...request, stream: true }, extras);
		const type = response.headers.get('content-type') ?? '';
		if (!response.body || !type.includes('text/event-stream')) {
			const whole = (await response.json()) as OpenRouterChatResponse;
			const text = whole.choices[0]?.message.content;
			if (text) onDelta(text);
			return whole;
		}

		let text = '';
		let model = '';
		let usage: OpenRouterUsage | undefined;
		let finished = false;
		let finishReason: string | null = null;
		// Tool calls arrive in pieces keyed by `index`; annotations whole, in any chunk.
		const calls = new Map<number, { id?: string; name: string; arguments: string }>();
		const annotations: OpenRouterAnnotation[] = [];

		/** Reads one line of the event stream. True at `[DONE]`. */
		const readLine = (raw: string): boolean => {
			const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
			// Blank lines end an event; `:` lines are keep-alive comments (": OPENROUTER PROCESSING").
			if (!line.startsWith('data:')) return false;
			const data = line.slice('data:'.length).trim();
			if (data === '[DONE]') return true;

			let chunk: OpenRouterStreamChunk;
			try {
				chunk = JSON.parse(data) as OpenRouterStreamChunk;
			} catch {
				// Whatever this event carried is lost, so the text can no longer be trusted as whole.
				throw new Error('OpenRouter sent a stream event that could not be read.');
			}
			const choice = chunk.choices?.[0];
			if (chunk.error || choice?.finish_reason === 'error') {
				throw new OpenRouterHttpError(streamErrorStatus(chunk.error?.code), '');
			}
			if (!model && typeof chunk.model === 'string') model = chunk.model;
			if (chunk.usage) usage = chunk.usage;
			if (choice?.finish_reason) {
				finished = true;
				finishReason = choice.finish_reason;
			}
			for (const piece of choice?.delta?.tool_calls ?? []) {
				const index = typeof piece.index === 'number' ? piece.index : calls.size;
				const call = calls.get(index) ?? { name: '', arguments: '' };
				if (piece.id) call.id = piece.id;
				if (piece.function?.name) call.name += piece.function.name;
				const args = piece.function?.arguments;
				if (typeof args === 'string') call.arguments += args;
				calls.set(index, call);
			}
			annotations.push(...(choice?.delta?.annotations ?? []));
			const content = choice?.delta?.content;
			if (typeof content === 'string' && content.length > 0) {
				text += content;
				onDelta(content);
			}
			return false;
		};

		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		let pending = '';
		let done = false;
		try {
			while (!done) {
				const { value, done: ended } = await reader.read();
				pending += ended ? decoder.decode() : decoder.decode(value, { stream: true });
				const lines = pending.split('\n');
				// The last piece is a line still arriving, unless the body has ended.
				pending = ended ? '' : (lines.pop() ?? '');
				for (const line of lines) {
					if (readLine(line)) {
						done = true;
						break;
					}
				}
				if (ended) break;
			}
		} finally {
			// Releases the connection whether the stream finished, failed, or said `[DONE]` early.
			await reader.cancel().catch(() => {});
		}

		// A body that just stops, with no finish reason and no `[DONE]`, was cut off.
		if (!done && !finished) throw new OpenRouterHttpError(502, '');
		const toolCalls = [...calls.entries()]
			.sort(([a], [b]) => a - b)
			.map(([, call]) => ({
				id: call.id,
				type: 'function',
				function: { name: call.name, arguments: call.arguments }
			}));
		return {
			model,
			choices: [
				{
					message: {
						content: text,
						...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
						...(annotations.length > 0 ? { annotations } : {})
					},
					finish_reason: finishReason
				}
			],
			usage
		};
	}
}

/**
 * The HTTP status a mid-stream `error.code` stands for. OpenRouter sends the upstream status as a
 * number; anything else is read as the provider being unavailable.
 */
function streamErrorStatus(code: number | string | undefined): number {
	return typeof code === 'number' && code >= 400 && code <= 599 ? code : 502;
}
