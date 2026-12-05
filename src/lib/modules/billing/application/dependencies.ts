import type { BillingGateway } from '../ports/billing-gateway';
import type { BillingRepository } from '../ports/billing-repository';

/** Every use case takes this as its first argument. Adapters are injected, never imported. */
export interface BillingDependencies {
	readonly repository: BillingRepository;
	readonly gateway: BillingGateway;
}
