import type { AgentAddress } from '../domain/agent';
import type { Item } from '../domain/item';

/**
 * The interpret seam: where an item's meaning is worked out, after it has arrived and never as part
 * of arriving (purpose.md, principle 3; ADR 0004's pipeline step 2).
 *
 * The home keeps a watermark, `interpreted_through`, the arrival number of the last item handed on.
 * Arrival writes nothing for this seam, so it costs no rows. When an `Interpreter` is plugged into
 * `AgentHome`, the outbox alarm hands it every item past the watermark, oldest first, in batches, and
 * moves the watermark only once a batch is accepted: at-least-once, like every other delivery from
 * the home.
 *
 * What plugs in here: a Queue producer whose consumer Worker (billed for CPU, not for waiting on a
 * model) splits spans, extracts entities, topics, and claims with offsets (graph only, no vectors;
 * ADR 0006), screens `content` items for prompt injection, and writes nodes and edges back to the
 * home over RPC. It runs on the owner's key.
 *
 * Recall R1 plugs in the first one: the `address-extract` Queue producer (`queue-extract.ts`), which
 * sends a pointer to the batch's range and never a body. A batch with nothing the policy extracts
 * is not offered at all while nothing is out; the home passes over it itself.
 */
export interface Interpreter {
	/** Accepts a batch for interpretation. Throw to have the same batch offered again later. */
	interpret(batch: InterpretBatch): Promise<void>;
}

export interface InterpretBatch {
	readonly agentId: string;
	readonly agent: AgentAddress;
	/** Oldest first. `n` is the item's arrival number, the watermark's unit. */
	readonly items: readonly (Item & { readonly n: number })[];
	/** The home's `extractor_version` (recall R1): an item is extracted once per version. */
	readonly version: number;
	/**
	 * Recall R2 (decision 14): which range the batch is. Absent: `new`, past `interpreted_through`.
	 * A `gap` (a stalled range re-handed) or `history` (the backlog) batch moves no hand-on mark.
	 */
	readonly range?: 'new' | 'gap' | 'history';
}
