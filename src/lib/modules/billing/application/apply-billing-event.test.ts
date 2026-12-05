import { beforeEach, describe, expect, it, vi } from 'vitest';

import { applyBillingEvent } from './apply-billing-event';
import { creditBalance } from '../domain/credits';
import type { BillingDependencies } from './dependencies';
import type { BillingEvent } from '../domain/billing-event';
import type { BillingGateway } from '../ports/billing-gateway';
import type { BillingRepository, Customer } from '../ports/billing-repository';
import type { CreditEntry } from '../domain/credits';

// A fake repository, not a mocked database. Because the application depends on a port rather than on
// D1, the whole webhook path is testable in-memory with no Stripe and no database.

const customer: Customer = { id: 'cus-local', userId: 'user-1', providerCustomerId: 'cus_stripe' };

function createFakeRepository() {
	const claimed = new Set<string>();
	const ledger: CreditEntry[] = [];
	const purchases: { providerPaymentId: string; status: string }[] = [];
	const subscriptions: { providerSubscriptionId: string; planId: string; status: string }[] = [];

	const repository: BillingRepository = {
		findCustomerByUserId: async () => customer,
		findCustomerByProviderId: async (id) => (id === customer.providerCustomerId ? customer : null),
		createCustomer: async () => customer,
		loadEntitlementState: async () => ({
			subscription: null,
			purchases: [],
			creditBalance: creditBalance(ledger)
		}),
		upsertSubscription: async ({ providerSubscriptionId, subscription }) => {
			const existing = subscriptions.find(
				(row) => row.providerSubscriptionId === providerSubscriptionId
			);
			if (existing) {
				existing.status = subscription.status;
				existing.planId = subscription.planId;
				return;
			}
			subscriptions.push({
				providerSubscriptionId,
				planId: subscription.planId,
				status: subscription.status
			});
		},
		recordPurchase: async ({ providerPaymentId }) => {
			purchases.push({ providerPaymentId, status: 'paid' });
		},
		markPurchaseRefunded: async (providerPaymentId) => {
			const purchase = purchases.find((row) => row.providerPaymentId === providerPaymentId);
			if (purchase) purchase.status = 'refunded';
		},
		appendCreditEntry: async ({ entry }) => {
			ledger.push(entry);
		},
		listCreditEntries: async () => ledger,
		claimEvent: async ({ eventId }) => {
			if (claimed.has(eventId)) return false;
			claimed.add(eventId);
			return true;
		},
		releaseEvent: async (eventId) => {
			claimed.delete(eventId);
		}
	};

	return { repository, ledger, purchases, subscriptions, claimed };
}

const gateway = {} as BillingGateway;

let fake: ReturnType<typeof createFakeRepository>;
let deps: BillingDependencies;

beforeEach(() => {
	fake = createFakeRepository();
	deps = { repository: fake.repository, gateway };
});

const creditPurchase: BillingEvent = {
	type: 'purchase.completed',
	id: 'evt_1',
	providerCustomerId: 'cus_stripe',
	productId: 'credits-1k',
	providerPaymentId: 'pi_1',
	amount: 1000,
	currency: 'gbp'
};

describe('applying a billing event', () => {
	it('records a purchase and grants the credits it carries', async () => {
		await applyBillingEvent(deps, creditPurchase);

		expect(fake.purchases).toHaveLength(1);
		expect(creditBalance(fake.ledger)).toBe(1000);
	});

	it('is a no-op when the same event is redelivered', async () => {
		// Stripe guarantees at-least-once delivery. Without the claim, this grants 2,000 credits.
		await applyBillingEvent(deps, creditPurchase);
		await applyBillingEvent(deps, creditPurchase);

		expect(fake.purchases).toHaveLength(1);
		expect(creditBalance(fake.ledger)).toBe(1000);
	});

	it('releases its claim when applying fails, so the provider retry is not swallowed', async () => {
		vi.spyOn(fake.repository, 'recordPurchase').mockRejectedValueOnce(new Error('d1 unavailable'));

		await expect(applyBillingEvent(deps, creditPurchase)).rejects.toThrow('d1 unavailable');
		expect(fake.claimed.has('evt_1')).toBe(false);

		// The retry now genuinely applies rather than being skipped as a duplicate.
		await applyBillingEvent(deps, creditPurchase);
		expect(creditBalance(fake.ledger)).toBe(1000);
	});

	it('does not grant credits for an unlock purchase', async () => {
		await applyBillingEvent(deps, { ...creditPurchase, productId: 'lifetime' });

		expect(fake.purchases).toHaveLength(1);
		expect(creditBalance(fake.ledger)).toBe(0);
	});

	it('upserts a subscription rather than duplicating it on every update', async () => {
		const changed: BillingEvent = {
			type: 'subscription.changed',
			id: 'evt_2',
			providerCustomerId: 'cus_stripe',
			providerSubscriptionId: 'sub_1',
			planId: 'pro',
			status: 'active',
			currentPeriodEnd: new Date('2026-08-01T00:00:00Z'),
			cancelAtPeriodEnd: false
		};

		await applyBillingEvent(deps, changed);
		await applyBillingEvent(deps, { ...changed, id: 'evt_3', status: 'canceled' });

		expect(fake.subscriptions).toHaveLength(1);
		expect(fake.subscriptions[0].status).toBe('canceled');
	});

	it('marks a purchase refunded', async () => {
		await applyBillingEvent(deps, creditPurchase);
		await applyBillingEvent(deps, {
			type: 'purchase.refunded',
			id: 'evt_4',
			providerCustomerId: 'cus_stripe',
			providerPaymentId: 'pi_1'
		});

		expect(fake.purchases[0].status).toBe('refunded');
	});

	it('ignores an event it does not care about without claiming it', async () => {
		await applyBillingEvent(deps, { type: 'ignored', id: 'evt_5' });

		expect(fake.claimed.size).toBe(0);
	});
});
