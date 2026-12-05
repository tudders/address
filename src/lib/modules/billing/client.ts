// The only browser-safe entry point for billing. Everything here is pure domain: no Stripe SDK, no
// secret, nothing that must not ship to a browser bundle.

export {
	featureKeys,
	isPlanId,
	isProductId,
	planList,
	plans,
	productList,
	products,
	type CreditProduct,
	type Feature,
	type Plan,
	type PlanId,
	type Product,
	type ProductId,
	type UnlockProduct
} from './domain/catalog';

export { formatMoney, type Currency, type Money } from './domain/money';

export { grantedFeatures, hasAccess, type EntitlementState } from './domain/entitlement';

export {
	isSubscriptionActive,
	type Subscription,
	type SubscriptionStatus
} from './domain/subscription';

export { isFulfilled, type Purchase, type PurchaseStatus } from './domain/purchase';

export { creditBalance, canSpend, type CreditEntry } from './domain/credits';

export { default as PricingTable } from './ui/pricing-table.svelte';
export { default as BillingSummary } from './ui/billing-summary.svelte';
