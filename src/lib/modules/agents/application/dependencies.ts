import type { AgentDirectory } from '../ports/agent-directory';
import type { AgentHomes } from '../ports/agent-homes';
import type { AttachmentStore, HookVerifier, OwnerContacts } from '../ports/arrivals';

export interface AgentsDependencies {
	readonly directory: AgentDirectory;
	readonly homes: AgentHomes;
	readonly newId: () => string;
	readonly now: () => Date;
}

/** What taking in email, webhooks, and voice needs on top: files, signatures, and owners. */
export interface ArrivalDependencies extends AgentsDependencies {
	readonly attachments: AttachmentStore;
	readonly hookVerifier: HookVerifier;
	readonly owners: OwnerContacts;
	/** The domain agents receive mail at (`<handle>@<domain>`). Null: email is switched off. */
	readonly emailDomain: string | null;
}
