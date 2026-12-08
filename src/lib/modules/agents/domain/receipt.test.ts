import { describe, expect, it } from 'vitest';

import { chainReceipt, maxCauseDepth, verbs, type Receipt, type ReceiptDraft } from './receipt';

const occurredAt = new Date('2026-12-05T10:00:00Z');

function draft(overrides: Partial<ReceiptDraft> = {}): ReceiptDraft {
	return {
		actor: 'user:u1',
		verb: 'create',
		target: 'agent:scout',
		targetVersion: 1,
		result: 'ok',
		contentHash: 'sha256:abc',
		...overrides
	};
}

describe('receipts', () => {
	it('fixes the kernel verbs', () => {
		expect(verbs).toEqual([
			'find',
			'describe',
			'read',
			'create',
			'update',
			'post',
			'link',
			'subscribe',
			'invoke',
			'grant',
			'revoke'
		]);
	});

	it('records an uncaused operation as the root of its own chain, witnessed by the platform', () => {
		const receipt = chainReceipt(draft(), { id: 'r1', occurredAt, cause: null });

		expect(receipt).toEqual({
			id: 'r1',
			...draft(),
			occurredAt,
			causeId: null,
			rootCauseId: 'r1',
			depth: 0,
			witness: 'platform',
			signature: null
		});
	});

	it('chains a caused operation to its cause and its root', () => {
		const root = chainReceipt(draft(), { id: 'r1', occurredAt, cause: null });
		const child = chainReceipt(draft({ verb: 'update' }), { id: 'r2', occurredAt, cause: root });
		const grandchild = chainReceipt(draft({ verb: 'post' }), {
			id: 'r3',
			occurredAt,
			cause: child
		});

		expect(grandchild).toMatchObject({ causeId: 'r2', rootCauseId: 'r1', depth: 2 });
	});

	it('refuses a chain past the depth cap, so a loop of agents cannot run forever', () => {
		const deep = { id: 'rx', rootCauseId: 'r1', depth: maxCauseDepth } as Receipt;

		expect(() => chainReceipt(draft(), { id: 'ry', occurredAt, cause: deep })).toThrow(/depth/);
	});
});
