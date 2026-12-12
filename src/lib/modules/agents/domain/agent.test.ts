import { describe, expect, it } from 'vitest';

import {
	addressOf,
	agentRules,
	pageLimit,
	pageRules,
	parseAmendment,
	parseBirthRequest
} from './agent';
import { InvalidAmendmentError, InvalidBirthError } from './errors';

function request(overrides: Record<string, string> = {}) {
	return {
		name: 'Scout',
		purpose: 'Find gardening forums worth joining',
		...overrides
	};
}

describe('birthing an agent', () => {
	it('takes a name and a purpose, trimmed, and nothing else', () => {
		expect(parseBirthRequest(request({ name: ' Scout ', purpose: ' Find forums ' }))).toEqual({
			name: 'Scout',
			purpose: 'Find forums',
			clientId: null
		});
	});

	it('gives every agent the address agent:<id>', () => {
		expect(addressOf('01jf8xq3m7k2v9t4h6w0r5n8cd')).toBe('agent:01jf8xq3m7k2v9t4h6w0r5n8cd');
	});

	it('lets any number of agents share a name, because a name is a label, not an identity', () => {
		expect(parseBirthRequest(request({ name: 'Scout' }))).toEqual(
			parseBirthRequest(request({ name: 'Scout' }))
		);
	});

	it('refuses an agent without a purpose', () => {
		expect(() => parseBirthRequest(request({ purpose: '   ' }))).toThrow(/needs a purpose/);
	});

	it('refuses an agent without a name', () => {
		expect(() => parseBirthRequest(request({ name: '' }))).toThrow(/needs a name/);
	});

	it('refuses a purpose past the limit', () => {
		expect(() =>
			parseBirthRequest(request({ purpose: 'x'.repeat(agentRules.purposeMax + 1) }))
		).toThrow(InvalidBirthError);
	});
});

describe('parseAmendment', () => {
	it('keeps only the fields sent, trimmed', () => {
		expect(parseAmendment({ name: '  Scout II ' })).toEqual({ name: 'Scout II' });
		expect(parseAmendment({ discoverable: false })).toEqual({ discoverable: false });
		expect(parseAmendment({ purpose: 'p', discoverable: true })).toEqual({
			purpose: 'p',
			discoverable: true
		});
	});

	it('refuses an empty change', () => {
		expect(() => parseAmendment({})).toThrow(InvalidAmendmentError);
	});

	it('applies the birth rules to name and purpose', () => {
		expect(() => parseAmendment({ name: '   ' })).toThrow(InvalidAmendmentError);
		expect(() => parseAmendment({ name: 'x'.repeat(agentRules.nameMax + 1) })).toThrow(
			InvalidAmendmentError
		);
		expect(() => parseAmendment({ purpose: 'x'.repeat(agentRules.purposeMax + 1) })).toThrow(
			InvalidAmendmentError
		);
	});
});

describe('pageLimit', () => {
	it.each([
		[undefined, pageRules.default],
		[0, pageRules.default],
		[-3, pageRules.default],
		[1.5, pageRules.default],
		[10, 10],
		[pageRules.max + 1, pageRules.max]
	])('%s → %s', (requested, expected) => {
		expect(pageLimit(requested)).toBe(expected);
	});
});
