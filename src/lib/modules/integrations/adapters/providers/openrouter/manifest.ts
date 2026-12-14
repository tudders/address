import {
	INTEGRATION_CONTRACT_VERSION,
	defineIntegration
} from '../../../domain/integration-manifest';
import { chatComplete, chatConverse, modelsList } from './operations';

export const manifest = defineIntegration({
	id: 'openrouter',
	displayName: 'OpenRouter',
	version: '1.0.0',
	contractVersion: INTEGRATION_CONTRACT_VERSION,
	auth: { type: 'api-key', fields: ['apiKey'] },
	capabilities: ['ai.generate'],
	operations: [chatComplete, chatConverse, modelsList],
	webhooks: false,
	polling: false
});
