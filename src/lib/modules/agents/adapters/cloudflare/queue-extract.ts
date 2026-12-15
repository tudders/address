// The extraction Queue (`address-extract`, producer binding `EXTRACT`), recall R1. The home's alarm
// sends one message per batch of items past `interpreted_through`; the consumer (`queue()` in
// worker.js, then the internal `/hooks/extract` route) reads the batch from the home
// (`ExtractHomes.extractionBatch`) and writes it back (`recordExtraction`). Pointers only: no body,
// no organisation, no key (scale.md rule 12).

import { recallRules } from '../../domain/recall';
import type { Interpreter } from '../../ports/interpreter';
import type { ExtractPointer } from '../../ports/extract-homes';

/** The producer side of the extraction Queue: the slice of `Queue` the home uses. */
export interface ExtractQueue {
	send(message: ExtractPointer): Promise<unknown>;
}

/**
 * The `Interpreter` over the extraction Queue: a batch is handed on as the range of its items and
 * the extractor version, and written back later. A send that throws leaves `interpreted_through`
 * where it was, so the alarm offers the same batch again; the write-back is idempotent by
 * `(n, version)`, so a batch sent twice is harmless.
 */
export function queueExtract(queue: ExtractQueue): Interpreter {
	return {
		async interpret(batch) {
			if (batch.items.length === 0) return;
			await queue.send({
				agentId: batch.agentId,
				from: batch.items[0].n,
				to: batch.items[batch.items.length - 1].n,
				version: batch.version,
				...(batch.range && batch.range !== 'new' ? { range: batch.range } : {})
			});
		}
	};
}

/** The longest hand-on delay a test may set. */
const handOnDelayMaxMs = 60 * 60_000;

/**
 * `EXTRACT_HANDON_MS`: how long a short batch waits before it is handed on, for tests (`preview:e2e`
 * sets 0, so a journey never waits). Outside production only, clamped to an hour; anything unset or
 * unreadable, and production always, is `recallRules.handOnDelayMs`. A var the Worker is started
 * with, not a binding or a secret.
 */
export function handOnDelayOf(env: { readonly APP_ENV?: string }): number {
	if (env.APP_ENV === 'production') return recallRules.handOnDelayMs;
	const raw = (env as { readonly EXTRACT_HANDON_MS?: unknown }).EXTRACT_HANDON_MS;
	if (raw === undefined || raw === null || raw === '') return recallRules.handOnDelayMs;
	const ms = Number(typeof raw === 'string' || typeof raw === 'number' ? raw : NaN);
	if (!Number.isFinite(ms)) return recallRules.handOnDelayMs;
	return Math.min(Math.max(0, Math.round(ms)), handOnDelayMaxMs);
}

const isCount = (value: unknown): value is number =>
	typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/**
 * Reads a message off the Queue. Null for anything malformed, which the consumer acknowledges and
 * logs rather than retrying for ever.
 */
export function parseExtractPointer(body: unknown): ExtractPointer | null {
	if (typeof body !== 'object' || body === null) return null;
	const { agentId, from, to, version, range } = body as Record<string, unknown>;
	if (typeof agentId !== 'string' || !agentId) return null;
	if (!isCount(from) || !isCount(to) || from > to || !isCount(version) || version < 1) return null;
	if (range !== undefined && range !== 'new' && range !== 'gap' && range !== 'history') return null;
	return { agentId, from, to, version, ...(range && range !== 'new' ? { range } : {}) };
}
