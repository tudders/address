// Workers-safe HTTP transport and vendor DTOs for OpenRouter. Everything vendor-shaped stays inside
// this file; nothing here leaks past the mapper. A small Fetch client is preferred over an SDK so it
// runs on the Workers runtime unchanged.
//
// The call goes straight to OpenRouter, or through Cloudflare AI Gateway when the app configures one
// (`gatewayRoute`). Through the gateway, the tenant's OpenRouter key still travels as the request's
// own `Authorization` (a per-request key beats any key stored in the gateway, so the tenant pays),
// the app's gateway token as `cf-aig-authorization`, and `cf-aig-no-wholesale` so a call can never
// fall back to Cloudflare's own billing.

export type OpenRouterRole = 'system' | 'user' | 'assistant';

export type OpenRouterChatRequest = {
	model: string;
	messages: readonly { role: OpenRouterRole; content: string }[];
	max_tokens?: number;
	/**
	 * How much a reasoning model thinks before it answers. `none` turns reasoning off where the model
	 * allows it; a model whose reasoning is mandatory refuses `none` with a 400.
	 */
	reasoning?: { effort: 'none' | 'minimal' | 'low' | 'medium' | 'high' };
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
};

export type OpenRouterChatResponse = {
	model: string;
	choices: readonly {
		message: { content: string | null };
		/** `length`: the answer stopped at `max_tokens`, so it is cut off (or empty: reasoning used it all). */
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
		delta?: { content?: string | null };
		finish_reason?: string | null;
	}[];
	usage?: OpenRouterUsage;
	error?: { code?: number | string; message?: string };
};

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
		return { model, choices: [{ message: { content: text }, finish_reason: finishReason }], usage };
	}
}

/**
 * The HTTP status a mid-stream `error.code` stands for. OpenRouter sends the upstream status as a
 * number; anything else is read as the provider being unavailable.
 */
function streamErrorStatus(code: number | string | undefined): number {
	return typeof code === 'number' && code >= 400 && code <= 599 ? code : 502;
}
