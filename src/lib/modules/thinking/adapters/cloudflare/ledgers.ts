import { durableObject } from '$lib/platform/cloudflare/durable-objects';
import type { LedgerScope } from '../../domain/agent';
import type { SettingsStore } from '../../ports/settings-store';
import type { UsageLedger } from '../../ports/usage-ledger';
import type { UsageRollup } from '../../ports/usage-rollup';

// Every agent's ledger is the Durable Object named by the agent's id, as its home is; every
// organisation's rollup is the one named by the organisation's id. There is no provisioning: the
// first call to a name creates the object, an agent's with the default settings.
//
// Every method is `async` and awaits: a stub returns a `JsRpcPromise`, which is thenable but not a
// native Promise, and Svelte's server-side `{#await}` needs a native one (see `agent-homes.ts`).
export function createLedgers(
	ledgers: Env['THINKING_LEDGER'],
	rollups: Env['THINKING_ROLLUP']
): {
	ledger: UsageLedger;
	settings: SettingsStore;
	rollup: UsageRollup;
} {
	// Beside the agent's home: the same name, in the same jurisdiction (null today).
	const ledgerOf = (scope: LedgerScope) =>
		durableObject(ledgers, scope.agent.id, scope.agent.jurisdiction ?? null);
	const rollupOf = (organizationId: string) => durableObject(rollups, organizationId);

	return {
		ledger: {
			reserve: async (request) => await ledgerOf(request).reserve(request),
			extend: async () => {
				throw new Error('R2: not built (workstream A)');
			},
			settle: async (scope, settlement) => await ledgerOf(scope).settle(scope, settlement),
			totals: async (scope, fromDay, toDay) => await ledgerOf(scope).totals(scope, fromDay, toDay),
			recent: async (scope, limit) => await ledgerOf(scope).recent(scope, limit),
			rekey: async (scope, connectionId, key) =>
				await ledgerOf(scope).rekey(scope, connectionId, key)
		},
		settings: {
			read: async (scope) => await ledgerOf(scope).settings(scope),
			key: async (scope) => await ledgerOf(scope).key(scope),
			write: async (scope, change) => await ledgerOf(scope).saveSettings(scope, change)
		},
		rollup: {
			read: async (organizationId, fromDay, toDay) =>
				await rollupOf(organizationId).read(fromDay, toDay)
		}
	};
}
