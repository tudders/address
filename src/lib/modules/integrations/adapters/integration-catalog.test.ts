import { describe, expect, it } from 'vitest';

import {
	integrationManifests,
	integrationManifestsFor,
	providersWith,
	testProvidersEnabled
} from './integration-catalog';
import { createProviderLoader } from './provider-loader';

// The E2E-only model providers (models stage 1) exist only when the app runs as the E2E run
// (`APP_ENV=test`): listed, loadable, and so connectable there, and nowhere else.

const testProviders = ['test-models-a', 'test-models-b'];
const env =
	(values: Record<string, string>) =>
	(key: string): string | undefined =>
		values[key];
const ids = (manifests: readonly { id: string }[]) => manifests.map((manifest) => manifest.id);

describe('the test model providers', () => {
	it('are switched on only by APP_ENV=test', () => {
		expect(testProvidersEnabled(env({ APP_ENV: 'test' }))).toBe(true);
		for (const appEnv of ['production', 'preview', 'development', 'TEST', ' test', '']) {
			expect(testProvidersEnabled(env({ APP_ENV: appEnv }))).toBe(false);
		}
		expect(testProvidersEnabled(() => undefined)).toBe(false);
		expect(testProvidersEnabled()).toBe(false);
	});

	it('are not in the catalogue outside the E2E run', () => {
		for (const id of testProviders) {
			expect(ids(integrationManifests)).not.toContain(id);
			expect(ids(integrationManifestsFor())).not.toContain(id);
			expect(ids(integrationManifestsFor(env({ APP_ENV: 'production' })))).not.toContain(id);
		}
		expect(ids(integrationManifests)).toContain('openrouter');
	});

	it('are in the catalogue in the E2E run', () => {
		const listed = ids(integrationManifestsFor(env({ APP_ENV: 'test' })));
		for (const id of [...testProviders, 'openrouter']) expect(listed).toContain(id);
	});

	it('cannot be loaded outside the E2E run, so they cannot be connected or run', async () => {
		for (const settings of [() => undefined, env({ APP_ENV: 'production' })]) {
			const load = createProviderLoader(settings);
			for (const id of testProviders) {
				await expect(load(id)).rejects.toThrow(`Unknown integration provider: ${id}`);
			}
		}
	});

	it('load in the E2E run, and keep the contract', async () => {
		const load = createProviderLoader(env({ APP_ENV: 'test' }));
		for (const id of testProviders) {
			expect((await load(id)).manifest.id).toBe(id);
		}
	});
});

describe('providersWith', () => {
	it('names the providers declaring a capability, test providers only in the E2E run', () => {
		expect(providersWith('ai.generate')).toEqual(['openrouter']);
		expect(providersWith('ai.generate', env({ APP_ENV: 'production' }))).toEqual(['openrouter']);
		expect(providersWith('ai.generate', env({ APP_ENV: 'test' }))).toEqual([
			'openrouter',
			...testProviders
		]);
	});

	it('names none for a capability no provider declares', () => {
		expect(providersWith('photos.read', env({ APP_ENV: 'test' }))).not.toContain('openrouter');
	});
});
