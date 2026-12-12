import { describe, expect, it } from 'vitest';

import { parseTurnMessage, queueTurns, type TurnMessage } from './queue-turns';

const turn = {
	agentId: 'agent-1',
	agent: 'agent:agent-1' as const,
	name: 'Scout',
	purpose: 'Find forums',
	messageId: 'm-1',
	author: 'user:sam',
	body: 'Create a forum called Allotment Swap',
	receivedAt: new Date(0),
	homeRows: 7
};

describe('the turns Queue producer', () => {
	it('sends a pointer, never the body, and answers later', async () => {
		const sent: TurnMessage[] = [];
		const turns = queueTurns({ send: async (message) => sent.push(message) });

		expect(await turns.begin(turn)).toBeNull();
		await turns.act({ agentId: 'agent-1', actionId: 'a-1', homeRows: 4 });

		expect(sent).toEqual([
			{ v: 1, kind: 'turn', agentId: 'agent-1', messageId: 'm-1', homeRows: 7 },
			{ v: 1, kind: 'action', agentId: 'agent-1', actionId: 'a-1', homeRows: 4 }
		]);
		expect(JSON.stringify(sent)).not.toContain('Allotment');
	});

	it('throws when the Queue refuses, so the home keeps the turn and tries again', async () => {
		const turns = queueTurns({
			send: async () => {
				throw new Error('queue unavailable');
			}
		});
		await expect(turns.begin(turn)).rejects.toThrow('queue unavailable');
	});

	it('reads a message back, and nothing malformed', () => {
		expect(
			parseTurnMessage({ v: 1, kind: 'turn', agentId: 'a', messageId: 'm', homeRows: 3 })
		).toEqual({ v: 1, kind: 'turn', agentId: 'a', messageId: 'm', homeRows: 3 });
		expect(parseTurnMessage({ v: 1, kind: 'action', agentId: 'a', actionId: 'x' })).toEqual({
			v: 1,
			kind: 'action',
			agentId: 'a',
			actionId: 'x',
			homeRows: 0
		});
		expect(parseTurnMessage({ v: 2, kind: 'turn', agentId: 'a', messageId: 'm' })).toBeNull();
		expect(parseTurnMessage({ v: 1, kind: 'turn', agentId: 'a' })).toBeNull();
		expect(parseTurnMessage('nonsense')).toBeNull();
	});
});
