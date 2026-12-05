import type { WebhookRepository } from '../ports/webhook-repository';
import type { WebhookSourceId } from '../domain/source';
import type { WebhookVerifier } from '../ports/webhook-verifier';

export interface WebhooksDependencies {
	readonly repository: WebhookRepository;
	/** Resolves the verifier for a source. Throws when the source's secret is not configured. */
	verifierFor(source: WebhookSourceId): WebhookVerifier;
}
