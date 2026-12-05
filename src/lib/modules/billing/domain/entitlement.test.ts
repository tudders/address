import { describe, expect, it } from 'vitest';

import { hasAccess, type EntitlementState } from './entitlement';
import type { Purchase } from './purchase';
import type { Subscription, SubscriptionStatus } from './subscription';

const now = new Date('2026-07-01T00:00:00Z');
const future = new Date('2026-08-01T00:00:00Z');
const past = new Date('2026-06-01T00:00:00Z');

function state(overrides: Partial<EntitlementState> = {}): EntitlementState {
	return { subscription: null, purchases: [], creditBalance: 0, ...overrides };
}

function subscription(status: SubscriptionStatus, currentPeriodEnd = future): Subscription {
	return { planId: 'pro', status, currentPeriodEnd, cancelAtPeriodEnd: false };
}

const lifetime: Purchase = { productId: 'lifetime', status: 'paid', purchasedAt: past };

describe('entitlements', () => {
	it('grants the features of an active plan', () => {
		const granted = state({ subscription: subscription('active') });

		expect(hasAccess(granted, 'export.csv', now)).toBe(true);
		// `pro` does not grant api.access; `team` does. A plan grants exactly what it declares.
		expect(hasAccess(granted, 'api.access', now)).toBe(false);
	});

	it('keeps access while a payment is being retried', () => {
		// past_due is dunning, not cancellation: revoking here locks out an expired card.
		expect(hasAccess(state({ subscription: subscription('past_due') }), 'export.csv', now)).toBe(
			true
		);
	});

	it('revokes access once a subscription is canceled', () => {
		expect(hasAccess(state({ subscription: subscription('canceled') }), 'export.csv', now)).toBe(
			false
		);
	});

	it('revokes access when the paid period has lapsed, even if the status still says active', () => {
		// The self-healing backstop: a missed `canceled` webhook must not grant access forever.
		expect(
			hasAccess(state({ subscription: subscription('active', past) }), 'export.csv', now)
		).toBe(false);
	});

	it('grants the features of a one-off unlock with no subscription at all', () => {
		expect(hasAccess(state({ purchases: [lifetime] }), 'export.csv', now)).toBe(true);
	});

	it('ignores an unpaid purchase', () => {
		const pending: Purchase = { ...lifetime, status: 'pending' };

		expect(hasAccess(state({ purchases: [pending] }), 'export.csv', now)).toBe(false);
	});

	it('does not let a credit pack grant features', () => {
		const credits: Purchase = { productId: 'credits-1k', status: 'paid', purchasedAt: past };

		expect(hasAccess(state({ purchases: [credits] }), 'export.csv', now)).toBe(false);
	});

	it('unions a subscription and an unlock', () => {
		const both = state({ subscription: subscription('active'), purchases: [lifetime] });

		expect(hasAccess(both, 'export.csv', now)).toBe(true);
		expect(hasAccess(both, 'projects.unlimited', now)).toBe(true);
	});
});
