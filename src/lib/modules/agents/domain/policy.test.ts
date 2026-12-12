import { describe, expect, it } from 'vitest';

import { gateFor, gateResultOf, type GateInput } from './policy';

// ADR 0005 rule 5b, as a table: what each proposal is allowed to do, in the order the rules apply.

const forum: GateInput = {
	root: 'instruction',
	count: 1,
	tool: 'create_forum',
	visibility: 'organisation',
	tainted: false,
	placeFound: true,
	knownDestination: false
};
const post: GateInput = { ...forum, tool: 'post', visibility: null };

describe('the gate for a proposed action', () => {
	it.each([
		['an untainted forum', forum, { decision: 'run' }],
		['an untainted post to a new place', post, { decision: 'run' }],
		[
			'a tainted post to a known place',
			{ ...post, tainted: true, knownDestination: true },
			{ decision: 'run' }
		],
		[
			'a tainted forum',
			{ ...forum, tainted: true },
			{ decision: 'approval', reason: 'new_destination' }
		],
		[
			'a tainted post to a place the agent never acted on',
			{ ...post, tainted: true },
			{ decision: 'approval', reason: 'new_destination' }
		],
		[
			'any public forum, tainted or not',
			{ ...forum, visibility: 'public' },
			{ decision: 'approval', reason: 'public' }
		],
		[
			'a root that is content',
			{ ...forum, root: 'content' },
			{ decision: 'refused', reason: 'content_root' }
		],
		[
			"a root that is the agent's own words",
			{ ...forum, root: 'self' },
			{ decision: 'refused', reason: 'content_root' }
		],
		[
			'two actions in one turn',
			{ ...forum, count: 2 },
			{ decision: 'refused', reason: 'too_many' }
		],
		[
			'a tool the agent does not have',
			{ ...forum, tool: 'send_email' },
			{ decision: 'refused', reason: 'unknown_tool' }
		],
		[
			'a post to no place in the organisation',
			{ ...post, placeFound: false },
			{ decision: 'refused', reason: 'no_place' }
		]
	] as const)('%s', (_, input, gate) => {
		expect(gateFor(input as GateInput)).toEqual(gate);
	});

	it('refuses a content root before anything else, however the rest reads', () => {
		expect(
			gateFor({ ...forum, root: 'content', count: 3, tool: 'nope', visibility: 'public' })
		).toEqual({ decision: 'refused', reason: 'content_root' });
	});

	it('names each decision for the security meter', () => {
		expect(gateResultOf({ decision: 'run' })).toBe('allowed');
		expect(gateResultOf({ decision: 'approval', reason: 'public' })).toBe('approval_requested');
		expect(gateResultOf({ decision: 'refused', reason: 'content_root' })).toBe(
			'blocked_content_root'
		);
		expect(gateResultOf({ decision: 'refused', reason: 'too_many' })).toBe(
			'blocked_tainted_policy'
		);
	});
});
