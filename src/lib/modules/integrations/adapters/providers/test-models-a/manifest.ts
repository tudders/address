import {
	INTEGRATION_CONTRACT_VERSION,
	defineIntegration
} from '../../../domain/integration-manifest';
import { chatConverse, modelsList } from './operations';

// An E2E-only model provider (models stage 1): `testOnly`, so it exists only when `APP_ENV=test`.
export const manifest = defineIntegration({
	id: 'test-models-a',
	displayName: 'Test models A',
	version: '1.0.0',
	contractVersion: INTEGRATION_CONTRACT_VERSION,
	auth: { type: 'api-key', fields: ['apiKey'] },
	capabilities: ['ai.generate'],
	operations: [chatConverse, modelsList],
	webhooks: false,
	polling: false,
	testOnly: true
});
