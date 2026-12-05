import type { BillingDependencies } from './dependencies';
import type { Customer } from '../ports/billing-repository';

export interface BillingUser {
	readonly id: string;
	readonly email: string;
	readonly name?: string;
}

/**
 * Returns the billing customer for a user, creating it at the provider on first use.
 *
 * Customers are created lazily rather than at signup: a user who never opens the pricing page never
 * needs a Stripe record, and creating one at signup means every signup depends on Stripe being up.
 *
 * The repository enforces one customer per user, so a concurrent double-call inserts once and both
 * callers read back the same row.
 */
export async function ensureCustomer(
	deps: BillingDependencies,
	user: BillingUser
): Promise<Customer> {
	const existing = await deps.repository.findCustomerByUserId(user.id);
	if (existing) return existing;

	const providerCustomerId = await deps.gateway.createCustomer({
		userId: user.id,
		email: user.email,
		name: user.name
	});

	return deps.repository.createCustomer({ userId: user.id, providerCustomerId });
}
