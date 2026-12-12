import type { AgentDirectory } from '../ports/agent-directory';
import type { AgentHomes } from '../ports/agent-homes';
import type { AttachmentStore, OwnerContacts } from '../ports/arrivals';
import type { MailRoutes } from '../ports/mail-routes';

export interface AgentsDependencies {
	readonly directory: AgentDirectory;
	readonly homes: AgentHomes;
	/** Where each issued mail address routes. Written when an address is issued. */
	readonly routes: MailRoutes;
	/** An agent's identity, made at birth (`domain/ids.ts`). */
	readonly newAgentId: () => string;
	/** Any other record's id: receipts, issued addresses. */
	readonly newId: () => string;
	/** A fresh local part for an agent called `name` (`localPartFor`). */
	readonly newLocalPart: (name: string) => string;
	readonly now: () => Date;
}

/**
 * What taking in email and voice needs on top: files and owners. A webhook needs neither: its home
 * verifies and stores it in one call (agents stage 7).
 */
export interface ArrivalDependencies extends AgentsDependencies {
	readonly attachments: AttachmentStore;
	readonly owners: OwnerContacts;
	/** The domain agents receive mail at (`<local part>@<domain>`). Null: email is switched off. */
	readonly emailDomain: string | null;
}
