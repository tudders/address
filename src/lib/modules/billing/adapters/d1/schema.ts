import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

import { purchaseStatuses } from '../../domain/purchase';
import { subscriptionStatuses } from '../../domain/subscription';

// Note on `user_id`: there is deliberately no foreign key to auth's `user` table. Declaring one
// would mean importing another module's schema, which is exactly the coupling this architecture
// forbids -- billing would then break every time Better Auth regenerated its tables. The two
// contexts share a database, not a schema. Referential integrity across a context boundary is the
// application's job, and the only writer of `user_id` here is `ensureCustomer`.

export const billingCustomer = sqliteTable('base_billing_customer', {
	id: text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID()),
	userId: text('user_id').notNull().unique(),
	providerCustomerId: text('provider_customer_id').notNull().unique(),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.notNull()
		.$defaultFn(() => new Date())
});

export const billingSubscription = sqliteTable(
	'base_billing_subscription',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		customerId: text('customer_id')
			.notNull()
			.references(() => billingCustomer.id, { onDelete: 'cascade' }),
		providerSubscriptionId: text('provider_subscription_id').notNull().unique(),
		planId: text('plan_id').notNull(),
		status: text('status', { enum: subscriptionStatuses }).notNull(),
		currentPeriodEnd: integer('current_period_end', { mode: 'timestamp_ms' }).notNull(),
		cancelAtPeriodEnd: integer('cancel_at_period_end', { mode: 'boolean' })
			.notNull()
			.default(false),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [index('base_billing_subscription_customer_idx').on(table.customerId, table.updatedAt)]
);

export const billingPurchase = sqliteTable(
	'base_billing_purchase',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		customerId: text('customer_id')
			.notNull()
			.references(() => billingCustomer.id, { onDelete: 'cascade' }),
		productId: text('product_id').notNull(),
		providerPaymentId: text('provider_payment_id').notNull().unique(),
		amount: integer('amount').notNull(),
		currency: text('currency').notNull(),
		status: text('status', { enum: purchaseStatuses }).notNull().default('paid'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [index('base_billing_purchase_customer_idx').on(table.customerId)]
);

// Append-only. Never UPDATE a row here and never store a running total: the balance is the sum of
// the deltas, which is the only shape that cannot lose a concurrent write.
export const billingCreditLedger = sqliteTable(
	'base_billing_credit_ledger',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		customerId: text('customer_id')
			.notNull()
			.references(() => billingCustomer.id, { onDelete: 'cascade' }),
		/** Positive when granted by a purchase, negative when spent. */
		delta: integer('delta').notNull(),
		reason: text('reason').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.notNull()
			.$defaultFn(() => new Date())
	},
	(table) => [index('base_billing_credit_ledger_customer_idx').on(table.customerId)]
);

// The idempotency ledger. The primary key IS the provider's event id, so a redelivered event fails
// to insert and is skipped rather than applied twice.
export const billingWebhookEvent = sqliteTable('base_billing_webhook_event', {
	id: text('id').primaryKey(),
	type: text('type').notNull(),
	processedAt: integer('processed_at', { mode: 'timestamp_ms' })
		.notNull()
		.$defaultFn(() => new Date())
});
