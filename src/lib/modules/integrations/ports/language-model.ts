// A reference capability port. This is the "typed capability mode": product code depends on
// `LanguageModel`, not on OpenRouter or any provider. Bind it to a connection with
// `createLanguageModel` in composition. Real products declare their own capability ports in product
// language (PhotoLibrary, BillingSource, IssueSource); this one ships as the worked example.

export type GenerationInput = {
	model: string;
	prompt: string;
	maxTokens?: number;
};

export type GenerationResult = {
	text: string;
	model: string;
};

export interface LanguageModel {
	generate(input: GenerationInput): Promise<GenerationResult>;
}
