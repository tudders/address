import { describe, expect, it } from 'vitest';

import { actionReasonText, canonicalInput, dispatchOf, receiptOf, type Action } from './action';

const placeId = '3f2a8c4e-1b2d-4e5f-8a9b-0c1d2e3f4a5b';

const action: Action = {
	id: 'action-1',
	messageId: 'm-1',
	initiator: 'user:sam',
	tool: 'create_forum',
	destination: `place:${placeId}`,
	visibility: 'organisation',
	input: { tool: 'create_forum', title: 'Allotment Swap', visibility: 'organisation' },
	inputHash: 'sha256:h',
	tainted: false,
	status: 'ready',
	reason: null,
	result: null,
	receiptId: null,
	createdAt: new Date(0),
	updatedAt: new Date(0),
	cites: []
};

describe('an action', () => {
	it('hashes the same input the same way, whatever order its keys were written in', () => {
		expect(
			canonicalInput({ visibility: 'organisation', title: 'A', tool: 'create_forum' } as never)
		).toBe(canonicalInput({ tool: 'create_forum', title: 'A', visibility: 'organisation' }));
	});

	it('dispatches a ready forum to the place id it allocated, and nothing that is not ready', () => {
		expect(dispatchOf(action)).toEqual({
			tool: 'create_forum',
			actionId: 'action-1',
			inputHash: 'sha256:h',
			placeId,
			title: 'Allotment Swap',
			visibility: 'organisation'
		});
		expect(dispatchOf({ ...action, status: 'awaiting_approval' })).toBeNull();
		expect(dispatchOf({ ...action, status: 'completed' })).toBeNull();
	});

	it('names its receipt by what the place did', () => {
		expect(receiptOf(action, { kind: 'created', placeId, placeReceiptId: 'r' }, 'a')).toEqual({
			verb: 'create',
			target: `place:${placeId}`
		});
		expect(receiptOf(action, { kind: 'reused', placeId }, 'a')).toEqual({
			verb: 'find',
			target: `place:${placeId}`
		});
		expect(
			receiptOf(
				action,
				{ kind: 'posted', placeId, threadId: 't', postId: 'p', placeReceiptId: 'r' },
				'a'
			)
		).toEqual({ verb: 'post', target: `place:${placeId}/post/p` });
		expect(receiptOf({ tool: 'unknown', destination: null }, null, 'a')).toEqual({
			verb: 'invoke',
			target: 'agent:a'
		});
	});

	it('explains each refusal in words for the owner', () => {
		expect(actionReasonText('too_many', 'Scout')).toBe('One action per message for now.');
		expect(actionReasonText('unknown_tool', 'Scout')).toBe("Scout can't do that yet.");
		expect(actionReasonText('approval_revoked', 'Scout')).toBe('An admin declined this.');
	});
});
