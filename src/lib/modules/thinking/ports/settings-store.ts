import type { LedgerScope } from '../domain/agent';
import type { AgentKey, StoredSettings, ThinkingSettings } from '../domain/routing';

// "Something must keep each agent's routing overrides and budget." Read on every thought, so it must
// be cheap to read; written rarely, by an owner.

export interface SettingsChange {
	readonly settings: ThinkingSettings;
	/** The agent's new key, sealed; null removes it; absent keeps the one it has. */
	readonly key?: AgentKey | null;
	readonly actor: string;
	readonly at: Date;
}

export interface SettingsStore {
	/** The agent's settings, or the defaults (version 0) when its owner has never saved any. */
	read(scope: LedgerScope): Promise<StoredSettings>;
	/**
	 * The agent's key with its seal, or null. Read only when the key's model list has to be fetched
	 * from the provider (models stage 1), never to show settings.
	 */
	key(scope: LedgerScope): Promise<AgentKey | null>;
	write(scope: LedgerScope, change: SettingsChange): Promise<StoredSettings>;
}
