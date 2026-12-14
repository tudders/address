import type { LedgerScope } from '../domain/agent';
import type { KeyChoice } from '../domain/routing';
import type { ModelList } from '../ports/model-catalogue';
import type { ThinkingDependencies } from './dependencies';

/**
 * The model list of the key an agent thinks on, or null when it cannot be read and nothing is kept.
 * The seal is asked of the agent's ledger only when the provider has to be read, so a thought on a
 * fresh list makes no call beyond the catalogue's one read. Never throws.
 */
export async function listOf(
	deps: ThinkingDependencies,
	scope: LedgerScope,
	key: KeyChoice,
	options: {
		readonly refresh?: boolean;
		readonly signal?: AbortSignal;
		readonly sealed?: string;
	} = {}
): Promise<ModelList | null> {
	const sealed =
		options.sealed ??
		(async () => {
			const held = await deps.settings.key(scope);
			// Changed since the settings were read: this list is for a key the agent no longer has.
			return held?.connectionId === key.connectionId ? held.sealed : null;
		});
	try {
		return await deps.catalogue.models({
			organizationId: scope.organizationId,
			connectionId: key.connectionId,
			sealed,
			...(options.refresh ? { refresh: true } : {}),
			...(options.signal ? { signal: options.signal } : {})
		});
	} catch (cause) {
		console.error('thinking: could not read a model list', cause);
		return null;
	}
}
