import { aiGenerateOperations } from '../domain/ai-generate';
import type { IntegrationCapabilityId } from '../domain/integration-capability';
import type { IntegrationManifest } from '../domain/integration-manifest';
import type { IntegrationOperation } from '../domain/integration-operation';
import type { IntegrationProvider } from '../ports/integration-provider';

/**
 * Capabilities whose operations belong to the capability, not to each provider (models stage 1): a
 * provider declaring one must declare every operation listed, with exactly these definitions, so a
 * product can run them on any provider's connection. A provider may add operations of its own.
 */
const capabilityContracts: Partial<
	Record<IntegrationCapabilityId, readonly IntegrationOperation[]>
> = {
	'ai.generate': aiGenerateOperations
};

// Checks a provider implementation against its manifest: every declared operation has a handler and
// nothing more, every operation names a capability the manifest declares, and the webhook adapter
// matches the webhook flag. A capability with a shared contract (`ai.generate`) also requires its
// operations, exactly as the capability defines them. Operation input/output schemas are enforced at manifest construction by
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

	for (const capability of manifest.capabilities) {
		for (const shared of capabilityContracts[capability] ?? []) {
			const declared = manifest.operations.find((operation) => operation.id === shared.id);
			if (!declared) {
				errors.push(`Capability ${capability} requires operation ${shared.id}.`);
			} else if (!sameJson(declared, shared)) {
				errors.push(`Operation ${shared.id} must use the shared ${capability} definition.`);
			}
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

/** Structural equality of two JSON values (operation definitions): key order does not matter. */
function sameJson(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((item, index) => sameJson(item, b[index]));
	}
	const left = a as Record<string, unknown>;
	const right = b as Record<string, unknown>;
	const keys = Object.keys(left).filter((key) => left[key] !== undefined);
	const otherKeys = Object.keys(right).filter((key) => right[key] !== undefined);
	return keys.length === otherKeys.length && keys.every((key) => sameJson(left[key], right[key]));
}
