// A place keeps its own receipts: the platform's record of every operation performed in it, with a
// cause chain. Same kernel shape as an agent home's receipts (agents/domain/receipt.ts). Duplicated
// deliberately for now; when a third context needs it, it moves to `$lib/shared` as the kernel.

export type PlaceVerb = 'create' | 'post';
export type WitnessType = 'platform' | 'tool_gateway' | 'runtime_asserted';
export type ReceiptResult = 'ok' | 'refused' | 'failed';

export interface PlaceReceipt {
	readonly id: string;
	/** `user:<id>` or `agent:<id>`. */
	readonly actor: string;
	readonly verb: PlaceVerb;
	/**
	 * `place:<placeId>`, `place:<placeId>/thread/<id>`, or `place:<placeId>/post/<id>`. Receipts
	 * written before place ids (agents stage 6) keep the slug they were written with.
	 */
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
	/**
	 * The caller's action id, when the operation was one (agents stage 6). Joins an agent home's
	 * receipt to this one; it is the result's retry key for that actor.
	 */
	readonly actionId: string | null;
}

export function threadTarget(placeId: string, threadId: string): string {
	return `place:${placeId}/thread/${threadId}`;
}

export function postTarget(placeId: string, postId: string): string {
	return `place:${placeId}/post/${postId}`;
}

/** The post a `post` receipt names, whatever form of place key it was written with. */
export function postIdOf(target: string): string | null {
	const at = target.lastIndexOf('/post/');
	return at < 0 ? null : target.slice(at + '/post/'.length);
}
