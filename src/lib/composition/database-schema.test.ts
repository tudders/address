import { getTableName } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import {
	base_auth_identity,
	base_auth_invitation,
	base_auth_member,
	base_auth_organization,
	base_auth_session,
	base_auth_user,
	base_auth_verification_token,
	billingCreditLedger,
	billingCustomer,
	billingPurchase,
	billingSubscription,
	billingWebhookEvent,
	integrationConnection,
	integrationCredential,
	integrationExecution,
	integrationOauthState,
	item,
	storageProbe,
	webhookDelivery
} from './database-schema';

describe('composed database schema', () => {
	it('uses the canonical base_<context>_<entity> name for every Drizzle table', () => {
		const tables = [
			base_auth_user,
			base_auth_session,
			base_auth_identity,
			base_auth_verification_token,
			base_auth_organization,
			base_auth_member,
			base_auth_invitation,
			billingCustomer,
			billingSubscription,
			billingPurchase,
			billingCreditLedger,
			billingWebhookEvent,
			storageProbe,
			integrationConnection,
			integrationCredential,
			integrationOauthState,
			integrationExecution,
			webhookDelivery,
			item
		];

		expect(tables.map(getTableName).sort()).toEqual(
			[
				'base_auth_identity',
				'base_auth_invitation',
				'base_auth_member',
				'base_auth_organization',
				'base_auth_session',
				'base_auth_user',
				'base_auth_verification_token',
				'base_billing_credit_ledger',
				'base_billing_customer',
				'base_billing_purchase',
				'base_billing_subscription',
				'base_billing_webhook_event',
				'base_diagnostics_storage_probe',
				'base_integration_connection',
				'base_integration_credential',
				'base_integration_execution',
				'base_integration_oauth_state',
				'base_webhook_delivery',
				'base_workspace_item'
			].sort()
		);
	});
});
