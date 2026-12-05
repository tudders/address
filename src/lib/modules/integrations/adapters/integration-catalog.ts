import { declarativeManifests } from './declarative/catalog';
import { integrationManifests as codeManifests } from './providers/manifest-registry.generated';
import type { IntegrationManifest } from '../domain/integration-manifest';

// The one list of what this app can connect to. Code plug-ins and JSON-declared integrations appear
// here as the same thing, because to everything downstream -- the catalog page, the connect form,
// the executor -- they are the same thing.
//
// A code plug-in wins a name clash, matching `loadIntegrationProvider`: the manifest shown must be
// the manifest of the implementation that will actually run.
export const integrationManifests: readonly IntegrationManifest[] = [
	...codeManifests,
	...declarativeManifests.filter(
		(manifest) => !codeManifests.some((code) => code.id === manifest.id)
	)
];
