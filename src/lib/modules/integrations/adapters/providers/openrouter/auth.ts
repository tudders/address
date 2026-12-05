// Maps the platform's resolved credential record into typed OpenRouter credentials. The vault hands
// over a plain record; this is where a provider states which fields it actually needs.
export type OpenRouterCredentials = {
	apiKey: string;
};

export function toOpenRouterCredentials(
	raw: Readonly<Record<string, string>>
): OpenRouterCredentials {
	const apiKey = raw.apiKey;
	if (!apiKey) throw new Error('OpenRouter connection is missing its apiKey credential.');
	return { apiKey };
}
