import type { AgentKey } from '../domain/routing';

// "Something must know which keys an organisation has, and seal one for an agent." The keys are
// integrations connections; composition supplies this from that module. Read when an owner opens or
// saves an agent's thinking settings, never on a model call.

export interface KeyOption {
	readonly connectionId: string;
	readonly label: string;
}

export interface KeyCatalogue {
	/** The organisation's connections an agent can think on: active, for this gateway's host. */
	list(organizationId: string): Promise<readonly KeyOption[]>;
	/** The connection sealed for an agent's ledger, or null when it cannot be (gone, revoked). */
	seal(organizationId: string, connectionId: string): Promise<AgentKey | null>;
}
