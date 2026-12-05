import { desc, eq, sql } from 'drizzle-orm';

import { getDb } from '$lib/platform/database/client';
import { isPlanId, isProductId } from '../../domain/catalog';
import * as schema from './schema';
import type { CreditEntry } from '../../domain/credits';
import type { EntitlementState } from '../../domain/entitlement';
import type { Purchase } from '../../domain/purchase';
import type { Subscription } from '../../domain/subscription';
import type { BillingRepository, Customer } from '../../ports/billing-repository';

export function createBillingRepository(d1: D1Database): BillingRepository {
	const db = getDb(d1, schema);

	return {
		async findCustomerByUserId(userId) {
			const row = await db
				.select()
				.from(schema.billingCustomer)
				.where(eq(schema.billingCustomer.userId, userId))
				.get();
			return row ?? null;
		},

		async findCustomerByProviderId(providerCustomerId) {
			const row = await db
				.select()
				.from(schema.billingCustomer)
				.where(eq(schema.billingCustomer.providerCustomerId, providerCustomerId))
				.get();
			return row ?? null;
		},

		async createCustomer({ userId, providerCustomerId }): Promise<Customer> {
			// Insert-or-ignore then read back, so two concurrent first-time checkouts converge on one
			// row instead of one of them exploding on the unique constraint.
			await db
				.insert(schema.billingCustomer)
				.values({ userId, providerCustomerId })
				.onConflictDoNothing();

			const row = await db
				.select()
				.from(schema.billingCustomer)
				.where(eq(schema.billingCustomer.userId, userId))
				.get();

			if (!row) throw new Error(`Failed to create billing customer for user ${userId}.`);
			return row;
		},

		async loadEntitlementState(customerId): Promise<EntitlementState> {
			// These are independent result shapes, so a join would multiply purchase rows and repeat the
			// subscription and balance. A D1 batch preserves the three shapes while paying one network
			// round trip for the section (ADR 0003).
			const [subscriptionRows, purchaseRows, balanceRows] = await db.batch([
				db
					.select()
					.from(schema.billingSubscription)
					.where(eq(schema.billingSubscription.customerId, customerId))
					.orderBy(desc(schema.billingSubscription.updatedAt))
					.limit(1),
				db
					.select()
					.from(schema.billingPurchase)
					.where(eq(schema.billingPurchase.customerId, customerId)),
				db
					.select({ balance: sql<number>`coalesce(sum(${schema.billingCreditLedger.delta}), 0)` })
					.from(schema.billingCreditLedger)
					.where(eq(schema.billingCreditLedger.customerId, customerId))
			]);
			const subscriptionRow = subscriptionRows[0];
			const balanceRow = balanceRows[0];

			// A plan or product deleted from the catalog stops granting anything. That is intended:
			// the catalog is the source of truth for what exists, and a stale row must not resurrect it.
			const subscription: Subscription | null =
				subscriptionRow && isPlanId(subscriptionRow.planId)
					? {
							planId: subscriptionRow.planId,
							status: subscriptionRow.status,
							currentPeriodEnd: subscriptionRow.currentPeriodEnd,
							cancelAtPeriodEnd: subscriptionRow.cancelAtPeriodEnd
						}
					: null;

			const purchases: Purchase[] = purchaseRows
				.filter((row) => isProductId(row.productId))
				.map((row) => ({
					productId: row.productId as Purchase['productId'],
					status: row.status,
					purchasedAt: row.createdAt
				}));

			return { subscription, purchases, creditBalance: balanceRow?.balance ?? 0 };
		},

		async upsertSubscription({ customerId, providerSubscriptionId, subscription }) {
			await db
				.insert(schema.billingSubscription)
				.values({
					customerId,
					providerSubscriptionId,
					planId: subscription.planId,
					status: subscription.status,
					currentPeriodEnd: subscription.currentPeriodEnd,
					cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
					updatedAt: new Date()
				})
				.onConflictDoUpdate({
					target: schema.billingSubscription.providerSubscriptionId,
					set: {
						planId: subscription.planId,
						status: subscription.status,
						currentPeriodEnd: subscription.currentPeriodEnd,
						cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
						updatedAt: new Date()
					}
				});
		},

		async recordPurchase({ customerId, productId, providerPaymentId, amount, currency }) {
			await db
				.insert(schema.billingPurchase)
				.values({ customerId, productId, providerPaymentId, amount, currency, status: 'paid' })
				.onConflictDoNothing();
		},

		async markPurchaseRefunded(providerPaymentId) {
			await db
				.update(schema.billingPurchase)
				.set({ status: 'refunded' })
				.where(eq(schema.billingPurchase.providerPaymentId, providerPaymentId));
		},

		async appendCreditEntry({ customerId, entry }) {
			await db.insert(schema.billingCreditLedger).values({
				customerId,
				delta: entry.delta,
				reason: entry.reason,
				createdAt: entry.createdAt
			});
		},

		async listCreditEntries(customerId): Promise<readonly CreditEntry[]> {
			const rows = await db
				.select()
				.from(schema.billingCreditLedger)
				.where(eq(schema.billingCreditLedger.customerId, customerId))
				.all();

			return rows.map((row) => ({
				delta: row.delta,
				reason: row.reason,
				createdAt: row.createdAt
			}));
		},

		async claimEvent({ eventId, type }): Promise<boolean> {
			// The insert IS the lock. `onConflictDoNothing` returns no rows when the event id is already
			// present, which is how a redelivered webhook is detected without a read-then-write race.
			const inserted = await db
				.insert(schema.billingWebhookEvent)
				.values({ id: eventId, type })
				.onConflictDoNothing()
				.returning({ id: schema.billingWebhookEvent.id });

			return inserted.length > 0;
		},

		async releaseEvent(eventId) {
			await db.delete(schema.billingWebhookEvent).where(eq(schema.billingWebhookEvent.id, eventId));
		}
	};
}
