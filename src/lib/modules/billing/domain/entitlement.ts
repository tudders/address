// Entitlements are derived, never stored. A cached `has_pro` column is a second source of truth that
// drifts the moment a webhook is missed; folding the current subscription and purchases on read
// cannot drift. This is the only place that decides what a user may do.

import { plans, products, type Feature } from './catalog';
import { isFulfilled, type Purchase } from './purchase';
import { isSubscriptionActive, type Subscription } from './subscription';

export interface EntitlementState {
	readonly subscription: Subscription | null;
	readonly purchases: readonly Purchase[];
	readonly creditBalance: number;
}

export function grantedFeatures(
	state: EntitlementState,
	now: Date = new Date()
): ReadonlySet<Feature> {
	const granted = new Set<Feature>();

	if (state.subscription && isSubscriptionActive(state.subscription, now)) {
		for (const feature of plans[state.subscription.planId].grants) granted.add(feature);
	}

	for (const purchase of state.purchases) {
		if (!isFulfilled(purchase)) continue;
		const product = products[purchase.productId];
		if (product.kind === 'unlock') {
			for (const feature of product.grants) granted.add(feature);
		}
	}

	return granted;
}

/**
 * The single access check for the whole application. A subscription and a lifetime unlock are
 * indistinguishable here by design: call sites ask what a user may *do*, never what they bought.
 */
export function hasAccess(
	state: EntitlementState,
	feature: Feature,
	now: Date = new Date()
): boolean {
	return grantedFeatures(state, now).has(feature);
}
