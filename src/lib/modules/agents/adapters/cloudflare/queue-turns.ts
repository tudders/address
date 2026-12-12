// The turns Queue (`address-turns`, producer binding `TURNS`), agents stage 6. The home's alarm sends
// one message per chat turn, or per granted action; the consumer (`queue()` in worker.js, then the
// internal `/hooks/turns` route) reads everything else from the home (scale.md rule 9).

import type { Turns } from '../../ports/turns';

/**
 * What travels on the turns Queue. Pointers only: no body, no organisation, no key.
 *
 * `homeRows` is what the home wrote for this message before sending it (the post, then delivery),
 * so the consumer's `interaction` meter can sum rows over the whole turn.
 */
export type TurnMessage =
	| {
			readonly v: 1;
			readonly kind: 'turn';
			readonly agentId: string;
			readonly messageId: string;
			readonly homeRows: number;
	  }
	| {
			readonly v: 1;
			readonly kind: 'action';
			readonly agentId: string;
			readonly actionId: string;
			readonly homeRows: number;
	  };

/** The producer side of the turns Queue: the slice of `Queue` the home uses. */
export interface TurnQueue {
	send(message: TurnMessage): Promise<unknown>;
}

/**
 * `Turns` over the turns Queue. A turn is handed on as a pointer and answered later: `begin`
 * returns null, the home marks the message `thinking`, and the consumer settles it through the
 * home. A send that throws leaves the item in the home's outbox, and the alarm tries again; the
 * consumer is idempotent, so a message sent twice is harmless.
 */
export function queueTurns(queue: TurnQueue): Turns {
	return {
		async begin(turn) {
			await queue.send({
				v: 1,
				kind: 'turn',
				agentId: turn.agentId,
				messageId: turn.messageId,
				homeRows: turn.homeRows
			});
			return null;
		},
		async act(action) {
			await queue.send({
				v: 1,
				kind: 'action',
				agentId: action.agentId,
				actionId: action.actionId,
				homeRows: action.homeRows
			});
		}
	};
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null;

/**
 * Reads a message off the Queue. Null for anything malformed, which the consumer acknowledges and
 * logs rather than retrying for ever.
 */
export function parseTurnMessage(body: unknown): TurnMessage | null {
	if (!isRecord(body) || body.v !== 1 || typeof body.agentId !== 'string') return null;
	const homeRows = typeof body.homeRows === 'number' && body.homeRows >= 0 ? body.homeRows : 0;
	if (body.kind === 'turn' && typeof body.messageId === 'string') {
		return { v: 1, kind: 'turn', agentId: body.agentId, messageId: body.messageId, homeRows };
	}
	if (body.kind === 'action' && typeof body.actionId === 'string') {
		return { v: 1, kind: 'action', agentId: body.agentId, actionId: body.actionId, homeRows };
	}
	return null;
}
