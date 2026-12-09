/**
 * The voice channel's ingestion contract: what a telephony provider's adapter hands the inbox for
 * each stretch of a call (`application/receive-transcript.ts`). No provider is wired yet; this is the
 * shape one must produce. Audio, if kept, goes to R2 first and arrives here as a key.
 */
export interface TranscriptSegment {
	/** The agent called, by id. */
	readonly agentId: string;
	/** The provider's call id: every segment of one call shares the locale `call:<callId>`. */
	readonly callId: string;
	/** Position of this segment in the call, from 0. With the call id, the redelivery key. */
	readonly segment: number;
	/** The caller's number, E.164. Becomes the author `phone:<e164>`. */
	readonly from: string;
	readonly to?: string | null;
	readonly text: string;
	readonly spokenAt: Date;
	/**
	 * The provider's verdict that the caller is the owner (a verified number, not just caller id,
	 * which is spoofable). Only then is the segment an instruction.
	 */
	readonly callerVerified: boolean;
	/** R2 key of the recording, when the adapter kept one. */
	readonly recordingKey?: string | null;
}
