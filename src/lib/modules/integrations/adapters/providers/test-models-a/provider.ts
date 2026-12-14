import { createTestModelsProvider } from '../_test-models/provider';
import { testModelsA } from '../_test-models/models';
import { manifest } from './manifest';
import type { IntegrationProvider } from '../../../ports/integration-provider';

export function createProvider(): IntegrationProvider {
	return createTestModelsProvider(manifest, testModelsA);
}
