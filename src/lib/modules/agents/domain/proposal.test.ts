import { describe, expect, it } from 'vitest';

import { parseAnswer, turnInstructions } from './proposal';

describe("reading a model's answer", () => {
	it('reads the reply and one proposed forum', () => {
		expect(
			parseAnswer(
				'{"say":"Creating it now.","actions":[{"tool":"create_forum","title":"Allotment Swap"}]}'
			)
		).toEqual({
			say: 'Creating it now.',
			actions: [{ tool: 'create_forum', title: 'Allotment Swap', visibility: 'organisation' }]
		});
	});

	it('reads a post, and an answer inside a fenced code block', () => {
		const answer = [
			'```json',
			'{"say":"Posted.","actions":[{"tool":"post","place":"allotment-swap","body":"Welcome!"}]}',
			'```'
		].join('\n');
		expect(parseAnswer(answer)).toEqual({
			say: 'Posted.',
			actions: [{ tool: 'post', place: 'allotment-swap', body: 'Welcome!' }]
		});
	});

	it('is a plain reply, with no actions, when the answer is not the shape', () => {
		expect(parseAnswer('I can create forums and post in them.')).toEqual({
			say: 'I can create forums and post in them.'
		});
		expect(parseAnswer('{"actions":[{"tool":"create_forum","title":"X"}]}')).toEqual({
			say: '{"actions":[{"tool":"create_forum","title":"X"}]}'
		});
		expect(parseAnswer('{not json')).toEqual({ say: '{not json' });
	});

	it('keeps the reply but drops every proposal when one has the wrong fields', () => {
		expect(
			parseAnswer(
				'{"say":"ok","actions":[{"tool":"create_forum","title":""},{"tool":"post","place":"x","body":"y"}]}'
			)
		).toEqual({ say: 'ok', actions: [] });
		expect(
			parseAnswer(
				'{"say":"ok","actions":[{"tool":"create_forum","title":"X","visibility":"world"}]}'
			)
		).toEqual({ say: 'ok', actions: [] });
	});

	it('keeps a tool the agent does not have as unknown, without its name, so it is refused', () => {
		expect(parseAnswer('{"say":"ok","actions":[{"tool":"send_email","to":"x@y.z"}]}')).toEqual({
			say: 'ok',
			actions: [{ tool: 'unknown' }]
		});
	});

	it('keeps every proposal, so the home can refuse more than one', () => {
		const answer = parseAnswer(
			'{"say":"ok","actions":[{"tool":"create_forum","title":"A"},{"tool":"create_forum","title":"B"}]}'
		);
		expect(answer.actions).toHaveLength(2);
	});

	it("tells the model who it is, its two tools, and the answer's shape", () => {
		const instructions = turnInstructions({ name: 'Scout', purpose: 'Find forums' });
		expect(instructions).toContain('You are Scout');
		expect(instructions).toContain('create_forum');
		expect(instructions).toContain('"say"');
	});
});
