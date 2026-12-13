// The relay from a turn's model to the people watching it (agents stage 8). The model call stays in
// the Queue consumer (`scale.md` rule 12), and the sockets are held by the agent's home, so the
// reply's words travel from here to there: batched, through `AgentHome.stream`, which runs no SQL
// and writes no row.
//
// What it relays is a preview. It is made by `sayStream()`, which keeps only the reply's words out
// of the model's JSON answer; it is never parsed, stored, or acted on, and the settled reply (the
// whole answer, validated and parsed) replaces it.
//
// Bounds, all from `liveRules` (stage 8 plan, decision 1):
//
//   - at most one `stream` call in flight;
//   - a new call no sooner than `streamFlushMs` (250 ms) after the last one began;
//   - at most `streamCallsPerTurn` (16) calls for the turn, across fallback attempts;
//   - none once nobody is watching (`stream` answers `{ watching: 0 }`), or once a call has failed.
//
// There is no timer: text is sent when a delta arrives, or a call returns, and the bounds allow it.
// What is still waiting when the turn settles is left to the settled reply.
//
// The relay is per turn, not per thought: the budget and the frame's `attempt` belong to the turn
// root. In stage 8 a turn has one thought, so `attempt` is `think()`'s.

import { liveRules, type TurnContext, type TurnHomes } from '$lib/modules/agents/server';
// Not yet on the agents entry point (`server.ts`); once it is, import it from there with the rest.
import { sayStream } from '$lib/modules/agents/server';

type StreamChunk = Parameters<TurnHomes['stream']>[1];

export interface LiveRelay {
	/** For `think({ onText })`. Never throws, never awaits. */
	onText(delta: string, attempt: number): void;
	/**
	 * Waits for a call in flight, so the turn's meter counts it and no `token` frame can trail the
	 * settled reply. Sends nothing more. `firstAt` is when the first call began (`now()`), or null.
	 */
	close(): Promise<{ calls: number; firstAt: number | null }>;
}

export interface LiveRelayInput {
	readonly homes: Pick<TurnHomes, 'stream'>;
	readonly agentId: string;
	/** The turn root's id: a chat message, or the mail or delivery being answered. */
	readonly causeId: string;
	/** `TurnContext.answering`, copied onto every chunk. */
	readonly answering: TurnContext['answering'];
	/** Epoch milliseconds. */
	readonly now: () => number;
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

export function createLiveRelay(input: LiveRelayInput): LiveRelay {
	const { homes, agentId, causeId, answering, now } = input;

	/** The attempt being relayed. A higher one restarts the preview; a lower one is over. */
	let attempt = 0;
	let say = sayStream();
	let seq = 0;
	/** Words read but not yet sent. */
	let waiting = '';

	let calls = 0;
	let firstAt: number | null = null;
	let lastAt = Number.NEGATIVE_INFINITY;
	let busy = false;
	let inFlight: Promise<void> = Promise.resolve();
	/** For good: the budget is spent, nobody watches, a call failed, or the turn closed. */
	let stopped = false;

	function stop(): void {
		stopped = true;
		waiting = '';
	}

	/** The next chunk's text: at most a frame's worth, and never half a character. */
	function take(): string {
		let end = Math.min(waiting.length, liveRules.tokenTextMax);
		if (end < waiting.length && isHighSurrogate(waiting.charCodeAt(end - 1))) end--;
		const text = waiting.slice(0, end);
		waiting = waiting.slice(end);
		return text;
	}

	async function send(chunk: StreamChunk): Promise<void> {
		try {
			const { watching } = await homes.stream(agentId, chunk);
			// Everyone left mid-turn: the rest of the reply costs nothing more.
			if (!(watching > 0)) stop();
		} catch (cause) {
			// A preview is never worth the turn. Stopping here also means this is said once.
			stop();
			console.error('live relay: a stream call failed; the preview stops', cause);
		} finally {
			busy = false;
		}
		flush();
	}

	function flush(): void {
		if (stopped || busy || waiting.length === 0) return;
		const at = now();
		if (at - lastAt < liveRules.streamFlushMs) return;
		if (calls >= liveRules.streamCallsPerTurn) {
			stop();
			return;
		}
		const chunk: StreamChunk = { causeId, answering, attempt, seq, text: take() };
		seq++;
		calls++;
		lastAt = at;
		firstAt ??= at;
		busy = true;
		inFlight = send(chunk);
	}

	return {
		onText(delta, n) {
			if (stopped || n < attempt) return;
			try {
				if (n > attempt) {
					// The next model: its answer is read from the start, and none of the last one's
					// unsent words survive. The budget and the pacing carry over.
					attempt = n;
					say = sayStream();
					seq = 0;
					waiting = '';
				}
				waiting += say.push(delta);
				flush();
			} catch (cause) {
				stop();
				console.error('live relay: could not read the answer; the preview stops', cause);
			}
		},

		async close() {
			stop();
			await inFlight;
			return { calls, firstAt };
		}
	};
}
