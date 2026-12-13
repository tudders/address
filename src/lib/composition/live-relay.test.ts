import { afterEach, describe, expect, it, vi } from 'vitest';

import { liveRules, type TurnHomes } from '$lib/modules/agents/server';
import { createLiveRelay } from './live-relay';

// The relay between a turn's model and the home's live sockets (agents stage 8), on a fake clock
// and a fake `stream` RPC whose answers the test releases by hand: what it sends, how often, and
// everything that makes it stop.

type Chunk = Parameters<TurnHomes['stream']>[1];

interface Call {
	readonly agentId: string;
	readonly chunk: Chunk;
	/** Answers the RPC. */
	answer(watching?: number): Promise<void>;
	fail(cause?: Error): Promise<void>;
}

function world(options: { answering?: Chunk['answering'] } = {}) {
	let clock = 1_000;
	const calls: Call[] = [];
	let inFlight = 0;
	let mostInFlight = 0;
	const homes: Pick<TurnHomes, 'stream'> = {
		stream(agentId, chunk) {
			inFlight++;
			mostInFlight = Math.max(mostInFlight, inFlight);
			return new Promise((resolve, reject) => {
				let settled = false;
				const settle = async (finish: () => void) => {
					// Answering a call twice is answering it once.
					if (settled) return;
					settled = true;
					inFlight--;
					finish();
					// Let the relay's own continuation run before the test goes on.
					await Promise.resolve();
					await Promise.resolve();
					await Promise.resolve();
				};
				calls.push({
					agentId,
					chunk,
					answer: (watching = 1) => settle(() => resolve({ watching })),
					fail: (cause = new Error('home unreachable')) => settle(() => reject(cause))
				});
			});
		}
	};
	const relay = createLiveRelay({
		homes,
		agentId: 'agent-scout',
		causeId: 'message-1',
		answering: options.answering ?? null,
		now: () => clock
	});
	return {
		relay,
		calls,
		homes,
		advance: (ms: number) => (clock += ms),
		now: () => clock,
		mostInFlight: () => mostInFlight,
		texts: () => calls.map((call) => call.chunk.text)
	};
}

const flushMs = liveRules.streamFlushMs;

afterEach(() => vi.restoreAllMocks());

describe('what the relay sends', () => {
	it('sends the first words at once, as a chunk for the turn root', async () => {
		const { relay, calls } = world();

		relay.onText('Hello ', 1);

		expect(calls).toHaveLength(1);
		expect(calls[0].agentId).toBe('agent-scout');
		expect(calls[0].chunk).toEqual({
			causeId: 'message-1',
			answering: null,
			attempt: 1,
			seq: 0,
			text: 'Hello'
		});
	});

	it("keeps only the reply's words from a JSON answer: no brace, key, or tool call", async () => {
		const { relay, calls, advance, texts } = world();
		const answer =
			'{"say":"Creating the forum Allotment Swap.","actions":[{"tool":"create_forum","title":"Allotment Swap","say":"not this"}]}';

		for (const piece of answer.match(/.{1,7}/g)!) {
			relay.onText(piece, 1);
			advance(flushMs);
			await calls.at(-1)?.answer();
		}
		await relay.close();

		expect(texts().join('')).toBe('Creating the forum Allotment Swap.');
		expect(texts().join('')).not.toMatch(/[{}"]|say|create_forum|not this/);
		expect(calls.map((call) => call.chunk.seq)).toEqual(calls.map((_, index) => index));
	});

	it('passes a plain-text answer through', async () => {
		const { relay, calls, advance, texts } = world();

		relay.onText('I can create ', 1);
		await calls[0].answer();
		advance(flushMs);
		relay.onText('forums.', 1);

		expect(texts().join('')).toBe('I can create forums.');
	});

	it('copies `answering` onto every chunk, so a mail turn can be headed', async () => {
		const answering = { channel: 'email', label: 'Seed Swap ideas' } as const;
		const { relay, calls, advance } = world({ answering });

		relay.onText('One ', 1);
		await calls[0].answer();
		advance(flushMs);
		relay.onText('two.', 1);

		expect(calls.map((call) => call.chunk.answering)).toEqual([answering, answering]);
	});

	it('sends nothing for text that carries no words yet', () => {
		const { relay, calls } = world();

		relay.onText('{"actions":[],', 1);
		relay.onText(' "sa', 1);

		expect(calls).toEqual([]);
	});

	it('never sends more than a frame may hold, or half a character', async () => {
		const { relay, calls } = world();
		const long = 'x'.repeat(liveRules.tokenTextMax - 1) + '😀' + 'y'.repeat(10);

		relay.onText(long, 1);

		expect(calls).toHaveLength(1);
		expect(calls[0].chunk.text).toBe('x'.repeat(liveRules.tokenTextMax - 1));
		expect(calls[0].chunk.text.length).toBeLessThanOrEqual(liveRules.tokenTextMax);
	});
});

describe('pacing', () => {
	it('batches what arrives within 250 ms of the last call', async () => {
		const { relay, calls, advance, texts } = world();

		relay.onText('One ', 1);
		await calls[0].answer();
		advance(flushMs - 1);
		relay.onText('two ', 1);
		relay.onText('three ', 1);
		expect(calls).toHaveLength(1);

		advance(1);
		relay.onText('four.', 1);

		expect(texts()).toEqual(['One', ' two three four.']);
	});

	it('has at most one call in flight, however fast the model writes', async () => {
		const { relay, calls, advance, mostInFlight, texts } = world();

		relay.onText('One ', 1);
		// The home is slow: a second, and words keep coming.
		for (let i = 0; i < 10; i++) {
			advance(100);
			relay.onText(`w${i} `, 1);
		}
		expect(calls).toHaveLength(1);

		// When the call returns and 250 ms have passed, what waited goes as one batch.
		await calls[0].answer();
		expect(calls).toHaveLength(2);
		expect(mostInFlight()).toBe(1);
		expect(texts()[1]).toBe(' w0 w1 w2 w3 w4 w5 w6 w7 w8 w9');
	});

	it('does not send the moment a quick call returns: 250 ms from the last start', async () => {
		const { relay, calls, advance } = world();

		relay.onText('One ', 1);
		advance(10);
		relay.onText('two ', 1);
		await calls[0].answer();
		expect(calls).toHaveLength(1);

		advance(flushMs - 10);
		relay.onText('three.', 1);
		expect(calls).toHaveLength(2);
	});

	it('spends at most 16 calls on a turn, then stops for good', async () => {
		const { relay, calls, advance } = world();

		for (let i = 0; i < 40; i++) {
			relay.onText(`w${i} `, 1);
			await calls.at(-1)?.answer();
			advance(flushMs);
		}
		const closed = await relay.close();

		expect(calls).toHaveLength(liveRules.streamCallsPerTurn);
		expect(closed.calls).toBe(16);
	});

	it('counts the budget across attempts', async () => {
		const { relay, calls, advance } = world();

		for (let i = 0; i < 10; i++) {
			relay.onText(`a${i} `, 1);
			await calls.at(-1)?.answer();
			advance(flushMs);
		}
		for (let i = 0; i < 10; i++) {
			relay.onText(`b${i} `, 2);
			await calls.at(-1)?.answer();
			advance(flushMs);
		}

		expect(calls).toHaveLength(16);
		expect(calls.filter((call) => call.chunk.attempt === 1)).toHaveLength(10);
		expect(calls.filter((call) => call.chunk.attempt === 2)).toHaveLength(6);
	});
});

describe('a fallback to the next model', () => {
	it('restarts the preview: a new attempt, seq from 0, and none of the old words', async () => {
		const { relay, calls, advance } = world();

		relay.onText('{"say":"The first model says ', 1);
		await calls[0].answer();
		advance(100);
		// Still waiting to be sent when the first model fails:
		relay.onText('something it never finishes', 1);
		advance(flushMs);
		relay.onText('{"say":"The second ', 2);
		await calls[1].answer();
		advance(flushMs);
		relay.onText('model answers."}', 2);

		expect(calls.map((call) => [call.chunk.attempt, call.chunk.seq, call.chunk.text])).toEqual([
			[1, 0, 'The first model says'],
			[2, 0, 'The second'],
			[2, 1, ' model answers.']
		]);
	});

	it('reads each attempt as its own answer: JSON after plain text', async () => {
		const { relay, calls, advance } = world();

		relay.onText('Plain words ', 1);
		await calls[0].answer();
		advance(flushMs);
		relay.onText('{"say":"Then JSON."}', 2);

		expect(calls[1].chunk).toMatchObject({ attempt: 2, seq: 0, text: 'Then JSON.' });
	});

	it('ignores a late word from an attempt that is over', async () => {
		const { relay, calls, advance } = world();

		relay.onText('Second ', 2);
		await calls[0].answer();
		advance(flushMs);
		relay.onText('late and stale ', 1);
		relay.onText('model.', 2);

		expect(calls.map((call) => call.chunk.text)).toEqual(['Second', ' model.']);
	});
});

describe('stopping', () => {
	it('stops for good once nobody is watching', async () => {
		const { relay, calls, advance } = world();

		relay.onText('One ', 1);
		await calls[0].answer(0);
		advance(flushMs * 4);
		relay.onText('two ', 1);
		relay.onText('three.', 1);

		expect(calls).toHaveLength(1);
		expect(await relay.close()).toEqual({ calls: 1, firstAt: 1_000 });
	});

	it('stops for good when a call throws, saying so once, and never throws itself', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { relay, calls, advance } = world();

		relay.onText('One ', 1);
		await calls[0].fail();
		advance(flushMs * 4);
		expect(() => relay.onText('two ', 1)).not.toThrow();
		relay.onText('three.', 1);

		expect(calls).toHaveLength(1);
		expect(error).toHaveBeenCalledOnce();
		await expect(relay.close()).resolves.toEqual({ calls: 1, firstAt: 1_000 });
	});

	it('survives a `stream` that throws instead of rejecting', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const relay = createLiveRelay({
			homes: {
				stream() {
					throw new Error('no binding');
				}
			},
			agentId: 'agent-scout',
			causeId: 'message-1',
			answering: null,
			now: () => 5
		});

		expect(() => relay.onText('One ', 1)).not.toThrow();
		relay.onText('two.', 1);

		await expect(relay.close()).resolves.toEqual({ calls: 1, firstAt: 5 });
		expect(error).toHaveBeenCalledOnce();
	});
});

describe('close', () => {
	it('waits for the call in flight, so the meter counts it and no frame trails the reply', async () => {
		const { relay, calls } = world();
		relay.onText('One ', 1);

		let closed: { calls: number; firstAt: number | null } | null = null;
		const closing = relay.close().then((result) => (closed = result));
		await Promise.resolve();
		await Promise.resolve();
		expect(closed).toBeNull();

		await calls[0].answer();
		await closing;
		expect(closed).toEqual({ calls: 1, firstAt: 1_000 });
	});

	it('sends nothing more: what was still waiting is left to the settled reply', async () => {
		const { relay, calls, advance } = world();

		relay.onText('One ', 1);
		advance(100);
		relay.onText('two ', 1);
		const closing = relay.close();
		advance(flushMs * 4);
		await calls[0].answer();
		relay.onText('three.', 1);
		await closing;

		expect(calls).toHaveLength(1);
		expect(await relay.close()).toEqual({ calls: 1, firstAt: 1_000 });
	});

	it('reports no call and no first token for a turn that said nothing', async () => {
		const { relay, calls } = world();
		expect(await relay.close()).toEqual({ calls: 0, firstAt: null });
		expect(calls).toEqual([]);
	});

	it('reports when the first call was made, for the time to first token', async () => {
		const { relay, calls, advance } = world();

		advance(420);
		relay.onText('{"say":"', 1);
		advance(80);
		relay.onText('Hello', 1);
		await calls[0].answer();

		expect(await relay.close()).toEqual({ calls: 1, firstAt: 1_500 });
	});
});
