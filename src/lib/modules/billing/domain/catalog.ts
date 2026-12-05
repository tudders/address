// The catalog is code, not data. Adding a plan or product means editing this one typed file and
// setting its price environment variable -- there is no table to seed and no admin screen to click.
// Everything downstream (entitlements, the pricing page, checkout) is derived from what is declared
// here, so the type checker is what tells you a change is complete.
//
// Provider price ids are NOT stored here. The domain names an environment key; the payment adapter
// resolves it. That is what keeps this file free of vendor identifiers and safe to import anywhere.

import { money, type Money } from './money';

/** Capabilities a plan or an unlock can grant. Check these, never a plan id, at a call site. */
export const featureKeys = ['projects.unlimited', 'api.access', 'export.csv'] as const;

export type Feature = (typeof featureKeys)[number];

export type PlanId = 'pro' | 'team';

export type ProductId = 'lifetime' | 'credits-1k' | 'credits-5k';

export interface Plan {
	readonly id: PlanId;
	readonly name: string;
	readonly description: string;
	readonly interval: 'month' | 'year';
	/** Display price only. The payment provider remains the source of truth for what is charged. */
	readonly price: Money;
	readonly priceEnvKey: string;
	readonly grants: readonly Feature[];
}

interface ProductBase {
	readonly id: ProductId;
	readonly name: string;
	readonly description: string;
	readonly price: Money;
	readonly priceEnvKey: string;
}

/** A one-off purchase that permanently grants features. */
export interface UnlockProduct extends ProductBase {
	readonly kind: 'unlock';
	readonly grants: readonly Feature[];
}

/** A one-off purchase that tops up a spendable credit balance. */
export interface CreditProduct extends ProductBase {
	readonly kind: 'credits';
	readonly credits: number;
}

export type Product = UnlockProduct | CreditProduct;

export const plans: Readonly<Record<PlanId, Plan>> = {
	pro: {
		id: 'pro',
		name: 'Pro',
		description: 'For individuals shipping real work.',
		interval: 'month',
		price: money(1900, 'gbp'),
		priceEnvKey: 'BILLING_PRICE_PRO',
		grants: ['projects.unlimited', 'export.csv']
	},
	team: {
		id: 'team',
		name: 'Team',
		description: 'Everything in Pro, plus programmatic access.',
		interval: 'month',
		price: money(4900, 'gbp'),
		priceEnvKey: 'BILLING_PRICE_TEAM',
		grants: ['projects.unlimited', 'export.csv', 'api.access']
	}
};

export const products: Readonly<Record<ProductId, Product>> = {
	lifetime: {
		kind: 'unlock',
		id: 'lifetime',
		name: 'Lifetime access',
		description: 'Pay once. Keep every Pro feature forever.',
		price: money(29900, 'gbp'),
		priceEnvKey: 'BILLING_PRICE_LIFETIME',
		grants: ['projects.unlimited', 'export.csv']
	},
	'credits-1k': {
		kind: 'credits',
		id: 'credits-1k',
		name: '1,000 credits',
		description: 'A small top-up.',
		price: money(1000, 'gbp'),
		priceEnvKey: 'BILLING_PRICE_CREDITS_1K',
		credits: 1000
	},
	'credits-5k': {
		kind: 'credits',
		id: 'credits-5k',
		name: '5,000 credits',
		description: 'Better value for heavy use.',
		price: money(4000, 'gbp'),
		priceEnvKey: 'BILLING_PRICE_CREDITS_5K',
		credits: 5000
	}
};

export const planList: readonly Plan[] = Object.values(plans);

export const productList: readonly Product[] = Object.values(products);

export function isPlanId(value: string): value is PlanId {
	return value in plans;
}

export function isProductId(value: string): value is ProductId {
	return value in products;
}
