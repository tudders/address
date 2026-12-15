import type { ExtractionBatch, ExtractionWrite } from '../domain/recall';

// The home as the extraction consumer sees it (recall R1). Internal, like `TurnHomes`: addressed by
// the agent id the consumer read off the `address-extract` Queue, never by an owner, and never
// reachable from a route a person calls. Each call is one read or one transaction in the home. An
// unborn home answers null.

/** The pointer the home sends to the `address-extract` Queue. Never a body (scale rule 12). */
export interface ExtractPointer {
	readonly agentId: string;
	/** Item `n`, inclusive. */
	readonly from: number;
	/** Item `n`, inclusive. */
	readonly to: number;
	/** The home's `extractor_version` when the batch was handed on. */
	readonly version: number;
	/**
	 * Recall R2 (decision 14): `new` (R1's), `gap` (a stalled range past `recall_since`), or
	 * `history` (the backlog). Absent means `new`. A `gap` or `history` batch thinks with
	 * `budgetShare: 0.5`.
	 */
	readonly range?: 'new' | 'gap' | 'history';
}

/** What `recordExtraction` wrote, for the `recall` meter. */
export interface RecordedExtraction {
	/** Items given an extraction record (they produced a claim or named a node). */
	readonly items: number;
	readonly claims: number;
	/** Nodes seen for the first time. */
	readonly nodes: number;
	readonly supersessions: number;
	/** The platform's `rowsWritten` for the whole transaction, watermark included. */
	readonly rowsWritten: number;
	/** `extracted_through` after the write. */
	readonly extractedThrough: number;
	/** True when every item already had a record at this version: a redelivery, nothing written. */
	readonly duplicate: boolean;
}

export interface ExtractHomes {
	/**
	 * The extractable items in `[from, to]`, with candidate nodes for names in them and the home's
	 * always-hubs. Read-only. Items the policy does not extract are left out.
	 */
	extractionBatch(pointer: ExtractPointer): Promise<ExtractionBatch | null>;
	/**
	 * Writes a validated batch back in one transaction: new nodes and aliases, claims and their
	 * supersessions, extraction records, day marks, then `extracted_through` by the contiguous rule.
	 * Idempotent by `(n, version)`. Publishes nothing to live sockets.
	 */
	recordExtraction(agentId: string, write: ExtractionWrite): Promise<RecordedExtraction | null>;
	/**
	 * Recall R2: the consumer could not extract a batch (no key, the day's budget, retries spent).
	 * `history`: pause the backlog until the next UTC day (budget) or the next settings change (no
	 * key). `gap`: leave it for the next day's re-hand. `new`: as R1, nothing. 0 or 1 row.
	 */
	extractionRefused(
		agentId: string,
		pointer: ExtractPointer,
		reason: 'budget_used' | 'no_key' | 'failed'
	): Promise<void>;
}
