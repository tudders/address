import { describe, expect, it } from 'vitest';

import { providerOfSealed, providersWith } from './server';

// What composition reads from integrations to find model keys without naming a vendor (models
// stage 1).

describe('the integrations server entry', () => {
	it('names the providers of a capability, the E2E test providers only when APP_ENV is test', () => {
		expect(providersWith('ai.generate')).toEqual(['openrouter']);
		expect(providersWith('ai.generate', (key) => (key === 'APP_ENV' ? 'test' : undefined))).toEqual(
			['openrouter', 'test-models-a', 'test-models-b']
		);
	});

	it('reads the provider of a sealed connection', () => {
		const sealed = JSON.stringify({
			v: 1,
			connection: { providerId: 'openrouter' },
			credential: {}
		});
		expect(providerOfSealed(sealed)).toBe('openrouter');
		expect(providerOfSealed('')).toBeNull();
	});
});
