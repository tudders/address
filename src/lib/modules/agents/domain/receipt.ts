// A receipt is the platform's record that an operation happened. It is not proof that the agent
// understood anything or that the result is true: the agent's own "why" is an interpretation,
// stored separately. Receipts are append-only, and the cause chain is what lets anyone answer
// "how did this happen?" by walking back to a root.

/** The kernel's fixed verbs. Types are open; verbs are not. */
export const verbs = [
	'find',
	'describe',
	'read',
	'create',
	'update',
	'post',
	'link',
	'subscribe',
	'invoke',
	'grant',
	'revoke'
] as const;

export type Verb = (typeof verbs)[number];

/** Who vouches for the receipt. Only the platform witnesses in this stage. */
export type WitnessType = 'platform' | 'tool_gateway' | 'runtime_asserted';

export type ReceiptResult = 'ok' | 'refused' | 'failed';

/**
 * A chain deeper than this is refused. Agents that wake each other must not be able to loop
 * forever; the cap is a kernel rule, not a tuning knob.
 */
export const maxCauseDepth = 16;

/** What the operation was, before the platform stamps it. */
export interface ReceiptDraft {
	/** Canonical key of who acted: `user:<id>` or `agent:<id>`. */
	readonly actor: string;
	readonly verb: Verb;
	/** Canonical key of what was acted on. */
	readonly target: string;
	readonly targetVersion: number;
	readonly result: ReceiptResult;
	/** Hash of the content the operation produced or read, so a later reader can detect change. */
	readonly contentHash: string;
	/**
	 * The action this receipt records or resolves (agents stage 6). The same id is on the place's
	 * receipt, so it is the join between an instruction and what it did elsewhere. Absent otherwise.
	 */
	readonly actionId?: string;
}

export interface Receipt extends ReceiptDraft {
	readonly id: string;
	readonly occurredAt: Date;
	readonly causeId: string | null;
	readonly rootCauseId: string;
	readonly depth: number;
	readonly witness: WitnessType;
	/** Null until receipts leave the platform (self-hosting or federation). */
	readonly signature: string | null;
}

export function chainReceipt(
	draft: ReceiptDraft,
	stamp: {
		id: string;
		occurredAt: Date;
		cause: Pick<Receipt, 'id' | 'rootCauseId' | 'depth'> | null;
	}
): Receipt {
	const depth = stamp.cause ? stamp.cause.depth + 1 : 0;
	if (depth > maxCauseDepth) {
		throw new RangeError(`Cause chain depth ${depth} exceeds the cap of ${maxCauseDepth}.`);
	}

	return {
		id: stamp.id,
		...draft,
		occurredAt: stamp.occurredAt,
		causeId: stamp.cause?.id ?? null,
		rootCauseId: stamp.cause?.rootCauseId ?? stamp.id,
		depth,
		witness: 'platform',
		signature: null
	};
}
