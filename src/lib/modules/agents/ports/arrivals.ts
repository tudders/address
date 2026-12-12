// What the inbox needs from outside the agent's home to take an arrival in: somewhere to put files,
// and who the owners are. Each is wired in `server.ts`. A webhook's signature is checked inside the
// home since stage 7 (`adapters/cloudflare/hook-signature.ts`), so the secret never leaves it.

/**
 * Where an item's files go. Attachments and raw sources are kept in R2, never inline in the home's
 * SQLite. Keys are per agent: deduplication never crosses an owner boundary (ADR 0004).
 */
export interface AttachmentStore {
	/** Stores the bytes once under a key derived from their hash, and returns that key. */
	put(agentId: string, bytes: Uint8Array, type: string): Promise<string>;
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
