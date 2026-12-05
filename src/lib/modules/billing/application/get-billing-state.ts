import type { BillingDependencies } from './dependencies';
import type { EntitlementState } from '../domain/entitlement';

/** A user with no billing customer yet is simply a user with nothing granted. Not an error. */
const empty: EntitlementState = { subscription: null, purchases: [], creditBalance: 0 };

/**
 * Loads everything an access check needs, in one go. Route guards and UI both read this, so there is
 * exactly one definition of "what has this user paid for".
 */
export async function getBillingState(
	deps: BillingDependencies,
	userId: string
): Promise<EntitlementState> {
	const customer = await deps.repository.findCustomerByUserId(userId);
	if (!customer) return empty;

	return deps.repository.loadEntitlementState(customer.id);
}
