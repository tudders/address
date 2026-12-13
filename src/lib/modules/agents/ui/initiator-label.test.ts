import { describe, expect, it } from 'vitest';

import { initiatorLabel } from './initiator-label';

// Who asked for an action (stage 8, decision 18), for the loaded approvals list and a card pushed
// live alike. The hooks are the page's own slice, which every member has.

const hooks = [
	{ id: 'h7k2m9p4q1w8e5r3', givenTo: 'Zapier: allotment form' },
	{ id: 'legacy', givenTo: 'Legacy webhook' }
];

describe('initiatorLabel', () => {
	it('shows a member by key, as before', () => {
		expect(initiatorLabel('user:u_01HZX', hooks)).toBe('user:u_01HZX');
	});

	it("shows a mail sender's address", () => {
		expect(initiatorLabel('person:ana@example.com', hooks)).toBe('ana@example.com');
	});

	it('shows who a webhook was given to', () => {
		expect(initiatorLabel('hook:h7k2m9p4q1w8e5r3', hooks)).toBe('Zapier: allotment form');
		expect(initiatorLabel('hook:legacy', hooks)).toBe('Legacy webhook');
	});

	it('says "a webhook" for a hook that is not on the page', () => {
		expect(initiatorLabel('hook:zzzzzzzzzzzzzzzz', hooks)).toBe('a webhook');
		expect(initiatorLabel('hook:h7k2m9p4q1w8e5r3', [])).toBe('a webhook');
	});

	it('never shows a hook id or a prefix for a person or a hook', () => {
		expect(initiatorLabel('person:ana@example.com', hooks)).not.toContain('person:');
		expect(initiatorLabel('hook:zzzzzzzzzzzzzzzz', hooks)).not.toContain('zzzz');
	});

	it('leaves a key it does not know as it is', () => {
		expect(initiatorLabel('agent:01m9dg51rbfpnpkgmptc3wxkxv', hooks)).toBe(
			'agent:01m9dg51rbfpnpkgmptc3wxkxv'
		);
	});
});
