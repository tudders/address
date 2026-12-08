import { describe, expect, it } from 'vitest';

import { addressOf, handleRules, parseBirthRequest } from './agent';
import { InvalidBirthError } from './errors';

function request(overrides: Record<string, string> = {}) {
	return {
		handle: 'scout',
		name: 'Scout',
		purpose: 'Find gardening forums worth joining',
		...overrides
	};
}

describe('birthing an agent', () => {
	it('accepts a handle, a name, and a purpose, trimmed', () => {
		expect(
			parseBirthRequest(request({ handle: '  scout ', name: ' Scout ', purpose: ' Find forums ' }))
		).toEqual({ handle: 'scout', name: 'Scout', purpose: 'Find forums' });
	});

	it('gives every agent the address agent:<handle>', () => {
		expect(addressOf('scout')).toBe('agent:scout');
	});

	it.each(['Scout', 'scout!', 'bad handle', '-scout', 'scout-', 'sc--out', 'ab', 'a'.repeat(33)])(
		'refuses the malformed handle %j',
		(handle) => {
			expect(() => parseBirthRequest(request({ handle }))).toThrow(InvalidBirthError);
		}
	);

	it.each(['scout-2', 'abc', 'a1b2c3', 'a'.repeat(32)])('accepts the handle %j', (handle) => {
		expect(parseBirthRequest(request({ handle })).handle).toBe(handle);
	});

	it('refuses a reserved handle, because platform addresses must never be claimable', () => {
		expect(() => parseBirthRequest(request({ handle: 'genesis' }))).toThrow(InvalidBirthError);
		expect(() => parseBirthRequest(request({ handle: 'platform' }))).toThrow(InvalidBirthError);
	});

	it('refuses an agent without a purpose', () => {
		expect(() => parseBirthRequest(request({ purpose: '   ' }))).toThrow(/needs a purpose/);
	});

	it('refuses an agent without a name', () => {
		expect(() => parseBirthRequest(request({ name: '' }))).toThrow(/needs a name/);
	});

	it('refuses a purpose past the limit', () => {
		expect(() =>
			parseBirthRequest(request({ purpose: 'x'.repeat(handleRules.purposeMax + 1) }))
		).toThrow(InvalidBirthError);
	});
});
