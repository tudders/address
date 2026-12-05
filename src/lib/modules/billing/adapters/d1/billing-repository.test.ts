import { describe, expect, it } from 'vitest';

import { createBillingRepository } from './billing-repository';

class FakeStatement {
	constructor(
		readonly query: string,
		private readonly database: FakeD1
	) {}

	bind(): this {
		return this;
	}

	async all(): Promise<D1Result<unknown>> {
		this.database.directCalls += 1;
		return this.database.resultFor(this.query);
	}
}

class FakeD1 {
	batchCalls = 0;
	directCalls = 0;

	prepare(query: string): FakeStatement {
		return new FakeStatement(query, this);
	}

	async batch(statements: readonly FakeStatement[]): Promise<D1Result<unknown>[]> {
		this.batchCalls += 1;
		return statements.map((statement) => this.resultFor(statement.query));
	}

	resultFor(query: string): D1Result<unknown> {
		const results = query.includes('base_billing_subscription')
			? [
					{
						id: 'subscription-1',
						customer_id: 'customer-1',
						provider_subscription_id: 'provider-subscription-1',
						plan_id: 'pro',
						status: 'active',
						current_period_end: 2_000,
						cancel_at_period_end: 0,
						updated_at: 1_000
					}
				]
			: query.includes('base_billing_purchase')
				? [
						{
							id: 'purchase-1',
							customer_id: 'customer-1',
							product_id: 'lifetime',
							provider_payment_id: 'payment-1',
							amount: 29_900,
							currency: 'gbp',
							status: 'paid',
							created_at: 1_500
						}
					]
				: [{ balance: 75 }];

		return { success: true, meta: {} as D1Meta & Record<string, unknown>, results };
	}
}

describe('D1 billing repository', () => {
	it('loads entitlement state in one D1 batch', async () => {
		const database = new FakeD1();
		const repository = createBillingRepository(database as unknown as D1Database);

		await expect(repository.loadEntitlementState('customer-1')).resolves.toEqual({
			subscription: {
				planId: 'pro',
				status: 'active',
				currentPeriodEnd: new Date(2_000),
				cancelAtPeriodEnd: false
			},
			purchases: [
				{
					productId: 'lifetime',
					status: 'paid',
					purchasedAt: new Date(1_500)
				}
			],
			creditBalance: 75
		});
		expect(database.batchCalls).toBe(1);
		expect(database.directCalls).toBe(0);
	});
});
