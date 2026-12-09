import type { ModelCatalogue } from '../ports/model-catalogue';
import type { ModelGateway } from '../ports/model-gateway';
import type { PromptScreen } from '../ports/prompt-screen';
import type { SettingsStore } from '../ports/settings-store';
import type { UsageLedger } from '../ports/usage-ledger';
import type { UsageRollup } from '../ports/usage-rollup';

export interface ThinkingDependencies {
	readonly catalogue: ModelCatalogue;
	readonly gateway: ModelGateway;
	readonly ledger: UsageLedger;
	readonly settings: SettingsStore;
	readonly rollup: UsageRollup;
	readonly screen: PromptScreen;
	readonly now: () => Date;
	/** A fresh unguessable token, used to mark where untrusted content begins and ends. */
	readonly newBoundary: () => string;
}
