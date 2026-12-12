import { describe, expect, it } from 'vitest';

import { initiatorOf, turnTaint, type TurnPart } from './turn';

// Stage 7's additions to a turn: who asked, by the root's author, and a webhook root's taint.

const constitution: TurnPart = { trust: 'instruction', role: 'system', text: 'You are Scout.' };
const ask: TurnPart = { trust: 'instruction', role: 'user', text: 'Create a forum' };

describe('the taint of a turn', () => {
	it("is stage 6's rule for chat and mail: content, or a tainted reply", () => {
		expect(turnTaint({ channel: 'chat' }, [constitution, ask])).toBe(false);
		expect(turnTaint({ channel: 'email' }, [constitution, ask])).toBe(false);
		expect(
			turnTaint({ channel: 'email' }, [
				constitution,
				ask,
				{ trust: 'content', source: 'quoted in an email from sam@example.com', text: 'x' }
			])
		).toBe(true);
		expect(
			turnTaint({ channel: 'chat' }, [constitution, { trust: 'self', text: 'x', tainted: true }])
		).toBe(true);
	});

	it('is always set for a webhook root, whatever it read', () => {
		expect(turnTaint({ channel: 'webhook' }, [constitution, ask])).toBe(true);
	});
});

describe('the initiator of a turn', () => {
	it('is a member, a member address, or a hook, by the root author', () => {
		expect(initiatorOf('user:sam')).toEqual({ kind: 'member', key: 'user:sam' });
		expect(initiatorOf('person:sam@example.com')).toEqual({
			kind: 'address',
			key: 'person:sam@example.com',
			email: 'sam@example.com'
		});
		expect(initiatorOf('hook:h1', true)).toEqual({
			kind: 'hook',
			key: 'hook:h1',
			hookId: 'h1',
			revoked: true
		});
	});

	it('is nobody for an author that can never ask', () => {
		expect(initiatorOf('agent:agent-1')).toBeNull();
		expect(initiatorOf('phone:+441234')).toBeNull();
	});
});
