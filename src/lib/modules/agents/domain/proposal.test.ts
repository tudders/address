import { describe, expect, it } from 'vitest';

import { proposalOf, turnFinalInstruction, turnInstructions } from './proposal';

describe('a proposal', () => {
	it('reads a forum, organisation-wide unless public is asked for', () => {
		expect(proposalOf({ tool: 'create_forum', title: ' Allotment Swap ' })).toEqual({
			tool: 'create_forum',
			title: 'Allotment Swap',
			visibility: 'organisation'
		});
		expect(proposalOf({ tool: 'create_forum', title: 'X', visibility: 'public' })).toMatchObject({
			visibility: 'public'
		});
	});

	it('reads a post, with its optional title and thread', () => {
		expect(proposalOf({ tool: 'post', place: 'allotment-swap', body: 'Welcome!' })).toEqual({
			tool: 'post',
			place: 'allotment-swap',
			body: 'Welcome!'
		});
		expect(
			proposalOf({ tool: 'post', place: 'x', body: 'y', title: 'T', thread: 't1' })
		).toMatchObject({ title: 'T', thread: 't1' });
	});

	it('is null when a known tool has the wrong fields', () => {
		expect(proposalOf({ tool: 'create_forum', title: '' })).toBeNull();
		expect(proposalOf({ tool: 'create_forum', title: 'X', visibility: 'world' })).toBeNull();
		expect(proposalOf({ tool: 'post', place: 'x' })).toBeNull();
		expect(proposalOf({ tool: 'post', place: 'x', body: 'y', title: 3 })).toBeNull();
		expect(proposalOf('create_forum')).toBeNull();
	});

	it('keeps a tool the agent does not have as unknown, without its name', () => {
		expect(proposalOf({ tool: 'send_email', to: 'x@y.z' })).toEqual({ tool: 'unknown' });
	});
});

describe("a turn's instructions (recall R2)", () => {
	const scout = { name: 'Scout', purpose: 'Find forums' };

	it('says who the agent is, that only the current message is a request, and one action by tool', () => {
		const instructions = turnInstructions(scout);
		expect(instructions).toContain('You are Scout');
		expect(instructions).toContain('Only the message you are answering now is a request');
		expect(instructions).toContain('at most one action per message');
		expect(instructions).toContain('create_forum');
		expect(instructions).toContain('plain text');
		expect(instructions).toContain('search the web');
		// Stage 6's JSON answer is gone: nothing asks for `say` or `actions`.
		expect(instructions).not.toMatch(/"say"|"actions"|JSON/);
	});

	it('names the recall tools and how current memory is only when they are offered', () => {
		expect(turnInstructions(scout)).not.toContain('resolve');
		const recall = turnInstructions(scout, { recall: true });
		expect(recall).toContain('resolve');
		expect(recall).toContain('read_thread');
		expect(recall).toContain('asOf');
		expect(recall).toContain('up to 6 at once, and 24 in one turn');
	});
});

describe("a turn's last step (recall R2)", () => {
	it('says to answer now from what was found, say what was not found, and cite: never a progress note', () => {
		expect(turnFinalInstruction).toMatch(/look nothing else up/i);
		expect(turnFinalInstruction).toMatch(/answer .*now/i);
		expect(turnFinalInstruction).toMatch(/could not find/i);
		expect(turnFinalInstruction).toMatch(/where each fact came from/i);
		expect(turnFinalInstruction).toMatch(/not .*what you would look up next/i);
	});
});
