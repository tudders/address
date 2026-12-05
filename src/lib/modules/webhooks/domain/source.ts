// The source catalog is code, exactly like billing's plan catalog: every outside system allowed to
// deliver a webhook is declared here, including which environment variable holds its shared secret.
// Secrets never appear in the domain; the catalog names an env key and `server.ts` resolves it, so
// registering a new source means editing this one file and setting its key.

export type WebhookSourceId = 'test';

export interface WebhookSource {
	readonly id: WebhookSourceId;
	readonly label: string;
	/** Name of the environment variable holding this source's signing secret. */
	readonly secretEnvKey: string;
}

export const sources: Readonly<Record<WebhookSourceId, WebhookSource>> = {
	/** The built-in exercise source: anything that can sign a request can deliver to it. */
	test: {
		id: 'test',
		label: 'Test source',
		secretEnvKey: 'WEBHOOK_TEST_SECRET'
	}
};

export const sourceList: readonly WebhookSource[] = Object.values(sources);

export function isWebhookSourceId(value: string): value is WebhookSourceId {
	return value in sources;
}
