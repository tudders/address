import type { IntegrationManifest } from '../domain/integration-manifest';
import type { IntegrationProvider } from '../ports/integration-provider';

// Checks a provider implementation against its manifest: every declared operation has a handler and
// nothing more, every operation names a capability the manifest declares, and the webhook adapter
// matches the webhook flag. Operation input/output schemas are enforced at manifest construction by
// `defineOperation`, so a provider that compiles already carries them.
export function validateProviderContract(provider: IntegrationProvider): readonly string[] {
	const errors: string[] = [];
	const manifest = provider.manifest as IntegrationManifest;
	const declaredOperations = new Set<string>(manifest.operations.map((operation) => operation.id));
	const implementedOperations = new Set(Object.keys(provider.operations));

	for (const operationId of declaredOperations) {
		if (!implementedOperations.has(operationId)) {
			errors.push(`Missing operation handler: ${operationId}`);
		}
	}
	for (const operationId of implementedOperations) {
		if (!declaredOperations.has(operationId)) {
			errors.push(`Undeclared operation handler: ${operationId}`);
		}
	}

	const declaredCapabilities = new Set<string>(manifest.capabilities);
	for (const operation of manifest.operations) {
		if (!declaredCapabilities.has(operation.capability)) {
			errors.push(
				`Operation ${operation.id} declares capability ${operation.capability} not listed in manifest capabilities.`
			);
		}
	}

	if (manifest.webhooks !== Boolean(provider.webhook)) {
		errors.push(
			manifest.webhooks
				? 'Manifest enables webhooks but no webhook adapter is implemented.'
				: 'Webhook adapter exists but the manifest does not enable webhooks.'
		);
	}

	return errors;
}

export function assertProviderContract(provider: IntegrationProvider): void {
	const errors = validateProviderContract(provider);
	if (errors.length > 0) {
		throw new Error(
			`Invalid integration provider "${provider.manifest.id}":\n- ${errors.join('\n- ')}`
		);
	}
}
