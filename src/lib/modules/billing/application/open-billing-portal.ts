import { NoCustomerError } from '../domain/errors';
import type { BillingDependencies } from './dependencies';

/**
 * Hands the user to the provider's own billing management screen (change card, view invoices,
 * cancel). Deliberately not rebuilt in-app: card handling and invoice history are the provider's
 * job, and every screen we do not build is a screen we do not have to keep PCI-compliant.
 */
export async function openBillingPortal(
	deps: BillingDependencies,
	input: { userId: string; returnUrl: string }
): Promise<{ url: string }> {
	const customer = await deps.repository.findCustomerByUserId(input.userId);
	if (!customer) throw new NoCustomerError();

	return deps.gateway.createPortalSession({
		providerCustomerId: customer.providerCustomerId,
		returnUrl: input.returnUrl
	});
}
