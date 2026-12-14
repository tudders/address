import { describe, expect, it } from 'vitest';
import { validateProviderContract } from '../../../application/provider-contract';
import { createProvider } from './provider';

describe('test-models-b integration contract', () => {
	it('matches its manifest', () => {
		expect(validateProviderContract(createProvider())).toEqual([]);
	});
});
