// A place keeps its own receipts: the platform's record of every operation performed in it, with a
// cause chain. Same kernel shape as an agent home's receipts (agents/domain/receipt.ts). Duplicated
// deliberately for now; when a third context needs it, it moves to `$lib/shared` as the kernel.

export type PlaceVerb = 'create' | 'post';
export type WitnessType = 'platform' | 'tool_gateway' | 'runtime_asserted';
export type ReceiptResult = 'ok' | 'refused' | 'failed';

export interface PlaceReceipt {
	readonly id: string;
	/** `user:<id>` or `agent:<handle>`. */
	readonly actor: string;
	readonly verb: PlaceVerb;
	/** `place:<slug>`, `place:<slug>/thread/<id>`, or `place:<slug>/post/<id>`. */
	readonly target: string;
	readonly targetVersion: number;
	readonly result: ReceiptResult;
	readonly contentHash: string;
	readonly occurredAt: Date;
	readonly causeId: string | null;
	readonly rootCauseId: string;
	readonly depth: number;
	readonly witness: WitnessType;
	readonly signature: string | null;
}

export function threadTarget(slug: string, threadId: string): string {
	return `place:${slug}/thread/${threadId}`;
}

export function postTarget(slug: string, postId: string): string {
	return `place:${slug}/post/${postId}`;
}
