// Identifiers that need no coordination to be unique (ADR 0007). Crockford base32, lowercase: no
// i, l, o, or u, so an id survives being read aloud, copied by hand, or used as a mail local part.

const alphabet = '0123456789abcdefghjkmnpqrstvwxyz';

/** Where random bytes come from. Injected so tests can pin an id. */
export type RandomBytes = (length: number) => Uint8Array;

export const systemRandom: RandomBytes = (length) => crypto.getRandomValues(new Uint8Array(length));

function encode(value: bigint, chars: number): string {
	let out = '';
	for (let i = 0; i < chars; i++) {
		out = alphabet[Number(value & 31n)] + out;
		value >>= 5n;
	}
	return out;
}

function valueOf(bytes: Uint8Array): bigint {
	let value = 0n;
	for (const byte of bytes) value = (value << 8n) | BigInt(byte);
	return value;
}

/** The leading `chars * 5` bits of `bytes` as base32. `bytes` must hold at least that many bits. */
export function base32Of(bytes: Uint8Array, chars: number): string {
	const spare = bytes.length * 8 - chars * 5;
	if (spare < 0) throw new Error(`${chars} base32 characters need ${chars * 5} bits.`);
	return encode(valueOf(bytes) >> BigInt(spare), chars);
}

/** `chars` random base32 characters: five bits of entropy each. */
export function randomToken(chars: number, random: RandomBytes = systemRandom): string {
	return encode(valueOf(random(Math.ceil((chars * 5) / 8))), chars);
}

/**
 * A new agent id: 48 bits of milliseconds then 80 random bits, as 26 characters. Time first, so ids
 * sort by birth and index inserts stay local; 80 random bits per millisecond, so two births never
 * collide and nothing has to check.
 */
export function newAgentId(now: number = Date.now(), random: RandomBytes = systemRandom): string {
	return encode(BigInt(now), 10) + randomToken(16, random);
}

const idPattern = /^[0-9a-hjkmnp-tv-z]{26}$/;

/** Whether the value is shaped like an agent id. Says nothing about whether the agent exists. */
export function isAgentId(value: string): boolean {
	return idPattern.test(value);
}

/**
 * Ids that sort in the order they were made, even within one millisecond: the random part steps by
 * one when the clock has not moved. For records written by one single-threaded writer (an agent's
 * home), so its trail reads in the order things happened, not in whatever order random bits fell.
 */
export function monotonicIds(
	clock: () => number = Date.now,
	random: RandomBytes = systemRandom
): () => string {
	let lastTime = -1;
	let lastRandom = 0n;
	return () => {
		const now = clock();
		if (now <= lastTime) lastRandom += 1n;
		else {
			lastTime = now;
			lastRandom = valueOf(random(10));
		}
		return encode(BigInt(lastTime), 10) + encode(lastRandom, 16);
	};
}
