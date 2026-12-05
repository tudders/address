// Money is always held in minor units (cents/pence) as an integer. Floating point never touches a
// price: 0.1 + 0.2 !== 0.3, and a rounding drift of one cent in a charge is a support ticket.

export const currencies = ['usd', 'gbp', 'eur'] as const;

export type Currency = (typeof currencies)[number];

export interface Money {
	readonly amount: number;
	readonly currency: Currency;
}

export function money(amount: number, currency: Currency): Money {
	if (!Number.isInteger(amount)) {
		throw new RangeError(`Money must be an integer in minor units; received ${amount}.`);
	}
	if (amount < 0) {
		throw new RangeError(`Money must not be negative; received ${amount}.`);
	}
	return { amount, currency };
}

export function formatMoney(value: Money, locale = 'en-GB'): string {
	return new Intl.NumberFormat(locale, {
		style: 'currency',
		currency: value.currency.toUpperCase()
	}).format(value.amount / 100);
}
