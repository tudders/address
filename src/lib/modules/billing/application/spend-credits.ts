import { creditBalance, spend } from '../domain/credits';
import { NoCustomerError } from '../domain/errors';
import type { BillingDependencies } from './dependencies';

export interface SpendCreditsInput {
	readonly userId: string;
	readonly amount: number;
	/** Why the credits were spent. Shows up in the ledger; make it greppable, e.g. `export:csv`. */
	readonly reason: string;
}

/**
 * Spends credits, throwing InsufficientCreditsError if the balance will not cover it.
 *
 * Concurrency note: this reads the balance and then appends, so two spends racing at the same
 * instant can both pass a check that only one should. The ledger keeps the arithmetic sound (the
 * balance simply goes negative rather than a write being lost), which is an acceptable trade for
 * most metering. If a product needs a hard guarantee -- credits that map to real money owed to a
 * third party, say -- serialize spends per customer through a Durable Object, exactly as
 * `auth/adapters/cloudflare/auth-rate-limiter.do.ts` serializes rate-limit counters.
 */
export async function spendCredits(
	deps: BillingDependencies,
	input: SpendCreditsInput
): Promise<{ balance: number }> {
	const customer = await deps.repository.findCustomerByUserId(input.userId);
	if (!customer) throw new NoCustomerError();

	const entries = await deps.repository.listCreditEntries(customer.id);
	const balance = creditBalance(entries);
	const entry = spend(balance, input.amount, input.reason);

	await deps.repository.appendCreditEntry({ customerId: customer.id, entry });

	return { balance: balance + entry.delta };
}
