import { declarativeManifests } from './declarative/catalog';
import { integrationManifests as codeManifests } from './providers/manifest-registry.generated';
import type { IntegrationCapabilityId } from '../domain/integration-capability';
import type { IntegrationManifest } from '../domain/integration-manifest';
import type { AppSettingReader } from '../ports/integration-provider';

// The one list of what this app can connect to. Code plug-ins and JSON-declared integrations appear
// here as the same thing, because to everything downstream -- the catalog page, the connect form,
// the executor -- they are the same thing.
//
// A code plug-in wins a name clash, matching `loadIntegrationProvider`: the manifest shown must be
// the manifest of the implementation that will actually run.
//
// A provider marked `testOnly` (the E2E model providers) is listed only when the app's settings say
// it runs as the E2E run, `APP_ENV=test`. Everywhere else it does not exist: the loader refuses it
// too, so it cannot be connected or run however its id arrives.
const allManifests: readonly IntegrationManifest[] = [
	...codeManifests,
	...declarativeManifests.filter(
		(manifest) => !codeManifests.some((code) => code.id === manifest.id)
	)
];

/** Whether the test-only providers exist here: only when `APP_ENV` is exactly `test`. */
export function testProvidersEnabled(settings?: AppSettingReader): boolean {
	return settings?.('APP_ENV') === 'test';
}

/** Whether a provider exists in this environment. */
export function isProviderAvailable(
	manifest: Pick<IntegrationManifest, 'testOnly'>,
	settings?: AppSettingReader
): boolean {
	return !manifest.testOnly || testProvidersEnabled(settings);
}

/** What this app can connect to, read with the app's settings (test providers in the E2E run). */
export function integrationManifestsFor(
	settings?: AppSettingReader
): readonly IntegrationManifest[] {
	return allManifests.filter((manifest) => isProviderAvailable(manifest, settings));
}

/** What this app can connect to, with no test provider: the catalogue anywhere but the E2E run. */
export const integrationManifests: readonly IntegrationManifest[] = integrationManifestsFor();

/** The ids of the providers that declare a capability, e.g. every provider of `ai.generate`. */
export function providersWith(
	capability: IntegrationCapabilityId,
	settings?: AppSettingReader
): readonly string[] {
	return integrationManifestsFor(settings)
		.filter((manifest) => manifest.capabilities.includes(capability))
		.map((manifest) => manifest.id);
}
