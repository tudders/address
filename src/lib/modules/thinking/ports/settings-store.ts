import type { LedgerScope } from '../domain/agent';
import type { StoredSettings, ThinkingSettings } from '../domain/routing';

// "Something must keep each agent's routing overrides and budget." Read on every thought, so it must
// be cheap to read; written rarely, by an owner.

export interface SettingsChange {
	readonly settings: ThinkingSettings;
	readonly actor: string;
	readonly at: Date;
}

export interface SettingsStore {
	/** The agent's settings, or the defaults (version 0) when its owner has never saved any. */
	read(scope: LedgerScope): Promise<StoredSettings>;
	write(scope: LedgerScope, change: SettingsChange): Promise<StoredSettings>;
}
