// What the inbox needs from outside the agent's home to take an arrival in: somewhere to put files,
// a way to check a webhook signature, and who the owners are. Each is wired in `server.ts`.

/**
 * Where an item's files go. Attachments and raw sources are kept in R2, never inline in the home's
 * SQLite. Keys are per agent: deduplication never crosses an owner boundary (ADR 0004).
 */
export interface AttachmentStore {
	/** Stores the bytes once under a key derived from their hash, and returns that key. */
	put(agentId: string, bytes: Uint8Array, type: string): Promise<string>;
}

/** Checks a webhook's signature under the agent's own secret. */
export interface HookVerifier {
	/** True when `signature` is the payload's signature under `secret`. */
	verify(secret: string, payload: string, signature: string): Promise<boolean>;
}

/** Who owns an agent, as far as instructing it goes. */
export interface OwnerContacts {
	/**
	 * Whether `email` is the verified address of one of the agent's owners: a member of its
	 * organisation. Mail from any other address is content, never instructions. Asked only for mail
	 * the receiving server vouched for, so spam never costs a lookup; one address at a time, so it
	 * never reads a roster (agents stage 5).
	 */
	isOwnerAddress(organizationId: string, email: string): Promise<boolean>;
}
