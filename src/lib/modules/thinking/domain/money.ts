// Money in the thinking module is whole micro-US-dollars (1 USD = 1,000,000). Integers add exactly,
// so a day's total is the sum of its calls with no float drift, and a call that costs a fraction of
// a cent is still visible.

export type MicroUsd = number;

export const microUsdPerUsd = 1_000_000;

/** Prices are quoted per million tokens. */
export const tokensPerPriceUnit = 1_000_000;

export function usdToMicro(usd: number): MicroUsd {
	return Math.round(usd * microUsdPerUsd);
}

/**
 * For a person to read. Under a cent shows enough places to be non-zero ("$0.0004", and down to
 * the micro-dollar, "$0.000019", since one cheap reply costs about that); a cent and above shows
 * cents.
 */
export function formatUsd(micro: MicroUsd): string {
	const usd = micro / microUsdPerUsd;
	if (micro === 0) return '$0.00';
	if (Math.abs(micro) < 100) return `$${usd.toFixed(6)}`;
	if (Math.abs(usd) < 0.01) return `$${usd.toFixed(4)}`;
	return `$${usd.toFixed(2)}`;
}
