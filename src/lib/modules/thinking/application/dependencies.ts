import type { ModelProfile } from '../domain/model';
import type { KeyCatalogue } from '../ports/key-catalogue';
import type { ModelCatalogue } from '../ports/model-catalogue';
import type { ModelGateway } from '../ports/model-gateway';
import type { PromptScreen } from '../ports/prompt-screen';
import type { SettingsStore } from '../ports/settings-store';
import type { UsageLedger } from '../ports/usage-ledger';
import type { UsageRollup } from '../ports/usage-rollup';

export interface ThinkingDependencies {
	/** Each key's model list, from its provider. Read once per thought on a key. */
	readonly catalogue: ModelCatalogue;
	readonly gateway: ModelGateway;
	/** The organisation's keys an agent can think on. Read on the settings page, never per thought. */
	readonly keys: KeyCatalogue;
	/**
	 * Outside production, an agent with no key rehearses: the gateway's fake answers, routed over
	 * `rehearsalModels`. Production is false, and an agent with no key is refused `no_key`.
	 */
	readonly rehearsal: boolean;
	/** The fixed list a rehearsing agent routes over. Never read when `rehearsal` is false. */
	readonly rehearsalModels: readonly ModelProfile[];
	readonly ledger: UsageLedger;
	readonly settings: SettingsStore;
	readonly rollup: UsageRollup;
	readonly screen: PromptScreen;
	readonly now: () => Date;
	/** A fresh unguessable token, used to mark where untrusted content begins and ends. */
	readonly newBoundary: () => string;
}
