export class BillingError extends Error {
	constructor(
		message: string,
		readonly code: string
	) {
		super(message);
		this.name = new.target.name;
	}
}

export class InsufficientCreditsError extends BillingError {
	constructor(
		readonly balance: number,
		readonly requested: number
	) {
		super(
			`Insufficient credits: balance ${balance}, requested ${requested}.`,
			'insufficient_credits'
		);
	}
}

export class UnknownCatalogItemError extends BillingError {
	constructor(id: string) {
		super(`"${id}" is not a plan or product in the billing catalog.`, 'unknown_catalog_item');
	}
}

export class MissingPriceError extends BillingError {
	constructor(envKey: string) {
		super(`Billing price is not configured; set ${envKey}.`, 'missing_price');
	}
}

export class NoCustomerError extends BillingError {
	constructor() {
		super('This user has no billing customer record yet.', 'no_customer');
	}
}

/**
 * A webhook body whose signature did not verify. Distinct from every other failure because it is
 * permanent: the route answers 400 so the provider stops retrying, where a processing failure
 * answers 500 so it retries.
 */
export class WebhookVerificationError extends BillingError {
	constructor(reason: string) {
		super(`Webhook signature verification failed: ${reason}`, 'webhook_verification_failed');
	}
}
