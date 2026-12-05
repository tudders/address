// Workers-safe HTTP transport and vendor DTOs for OpenRouter. Everything vendor-shaped stays inside
// this file; nothing here leaks past the mapper. A small Fetch client is preferred over an SDK so it
// runs on the Workers runtime unchanged.

export type OpenRouterChatRequest = {
	model: string;
	messages: readonly { role: 'user'; content: string }[];
	max_tokens?: number;
};

export type OpenRouterChatResponse = {
	model: string;
	choices: readonly { message: { content: string } }[];
};

export class OpenRouterHttpError extends Error {
	constructor(
		readonly status: number,
		readonly detail: string
	) {
		super(`OpenRouter HTTP ${status}`);
		this.name = 'OpenRouterHttpError';
	}
}

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';

export class OpenRouterClient {
	constructor(
		private readonly apiKey: string,
		private readonly signal?: AbortSignal
	) {}

	async chatComplete(request: OpenRouterChatRequest): Promise<OpenRouterChatResponse> {
		const response = await fetch(ENDPOINT, {
			method: 'POST',
			headers: {
				authorization: `Bearer ${this.apiKey}`,
				'content-type': 'application/json'
			},
			body: JSON.stringify(request),
			signal: this.signal
		});

		if (!response.ok) {
			const detail = await response.text().catch(() => '');
			throw new OpenRouterHttpError(response.status, detail);
		}

		return (await response.json()) as OpenRouterChatResponse;
	}
}
