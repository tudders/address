import { describe, expect, it } from 'vitest';

import { AgentNotFoundError } from '../domain/errors';
import { chainReceipt } from '../domain/receipt';
import type { AgentHomes, HookDeliveryInput, HookReceived } from '../ports/agent-homes';
import { inboxNotUsed } from './not-used.testing';
import { hookRefusalStatus, receiveHook, signedDeliveryOf } from './receive-hook';

// The edge of a webhook delivery (stage 7): which headers it needs, what is refused before the home
// is called, and how the home's answer is passed on. Verifying the signature and storing the item
// are the home's, in one call; `agents-hooks-api.test.ts` runs them through the route with the real
// signature check.

const agentId = '01m9dg51rbfpnpkgmptc3wxkxv';
const now = new Date('2026-12-12T12:00:00Z');
const nowSeconds = now.getTime() / 1000;

function headers(values: Record<string, string>) {
	return new Headers(values);
}

const v1 = (timestamp = nowSeconds) => ({
	'webhook-id': 'msg_1',
	'webhook-timestamp': String(timestamp),
	'webhook-signature': 'v1,c2lnbmF0dXJl v1,b3RoZXI='
});

const receipt = chainReceipt(
	{
		actor: 'hook:h1',
		verb: 'post',
		target: `agent:${agentId}/inbox/i1`,
		targetVersion: 1,
		result: 'ok',
		contentHash: 'sha256:0'
	},
	{ id: 'r1', occurredAt: now, cause: null }
);

function world(answer: HookReceived | Error = stored(false)) {
	const calls: { agentId: string; input: HookDeliveryInput }[] = [];
	const homes = {
		...inboxNotUsed,
		async receiveHook(id: string, input: HookDeliveryInput) {
			calls.push({ agentId: id, input });
			if (answer instanceof Error) throw answer;
			return answer;
		}
	} as unknown as AgentHomes;
	return { calls, deps: { homes, now: () => now } };
}

function stored(duplicate: boolean, capped = false): HookReceived {
	return {
		ok: true,
		arrived: {
			item: {
				id: 'i1',
				agent: `agent:${agentId}`,
				channel: 'webhook',
				locale: 'hook:h1',
				author: 'hook:h1',
				trust: 'instruction',
				subject: null,
				body: 'Post a welcome',
				contentHash: 'sha256:0',
				externalId: 'msg_1',
				attachments: [],
				meta: {},
				receivedAt: now,
				causeId: null,
				status: capped ? 'refused' : 'delivered',
				reason: null,
				receiptId: 'r1'
			},
			receipt,
			duplicate
		},
		hook: { id: 'h1', trust: 'instruction', givenTo: 'Zapier' },
		capped
	};
}

describe('reading a delivery', () => {
	it('reads Standard Webhooks v1 headers, every space-separated signature kept', () => {
		expect(signedDeliveryOf('{"a":1}', headers(v1()))).toEqual({
			scheme: 'v1',
			id: 'msg_1',
			timestamp: nowSeconds,
			signatures: ['v1,c2lnbmF0dXJl', 'v1,b3RoZXI='],
			body: '{"a":1}'
		});
	});

	it('reads a legacy signature when no v1 header is sent, for the home to judge by its URL', () => {
		expect(signedDeliveryOf('x', headers({ 'x-webhook-signature': 'abc' }))).toEqual({
			scheme: 'legacy',
			signature: 'abc',
			body: 'x'
		});
	});

	it('is invalid_arrival for a missing, partial, or malformed v1 header set', () => {
		const cases: Record<string, string>[] = [
			{},
			{ 'webhook-id': 'msg_1', 'webhook-timestamp': String(nowSeconds) },
			{ ...v1(), 'webhook-timestamp': 'yesterday' },
			{ ...v1(), 'webhook-id': 'has space' },
			{ ...v1(), 'webhook-id': 'x'.repeat(129) },
			{ ...v1(), 'webhook-signature': '   ' }
		];
		for (const values of cases) {
			expect(signedDeliveryOf('x', headers(values))).toBe('invalid_arrival');
		}
	});
});

describe('receiving a delivery', () => {
	it('hands a well-formed delivery to the home in one call, with the URL hook and the time', async () => {
		const { deps, calls } = world();
		const result = await receiveHook(deps, {
			agentId,
			hookId: 'h1',
			payload: '{"text":"Post a welcome"}',
			headers: headers(v1())
		});
		expect(result).toMatchObject({
			ok: true,
			value: { capped: false, hook: { id: 'h1' }, arrived: { duplicate: false } }
		});
		expect(calls).toEqual([
			{
				agentId,
				input: {
					hookId: 'h1',
					at: now,
					delivery: expect.objectContaining({ scheme: 'v1', id: 'msg_1' })
				}
			}
		]);
	});

	it('passes on a replay as the first item, and a cap as stored-but-refused', async () => {
		expect(
			await receiveHook(world(stored(true)).deps, {
				agentId,
				hookId: 'h1',
				payload: 'x',
				headers: headers(v1())
			})
		).toMatchObject({ ok: true, value: { arrived: { duplicate: true } } });
		expect(
			await receiveHook(world(stored(false, true)).deps, {
				agentId,
				hookId: 'h1',
				payload: 'x',
				headers: headers(v1())
			})
		).toMatchObject({ ok: true, value: { capped: true } });
	});

	it('refuses a timestamp outside five minutes without calling the home', async () => {
		for (const shift of [-6 * 60, 6 * 60]) {
			const { deps, calls } = world();
			const result = await receiveHook(deps, {
				agentId,
				hookId: 'h1',
				payload: 'x',
				headers: headers(v1(nowSeconds + shift))
			});
			expect(result).toMatchObject({ ok: false, reason: 'stale_signature' });
			expect(calls).toEqual([]);
		}
		// Five minutes exactly is inside.
		const { deps, calls } = world();
		await receiveHook(deps, {
			agentId,
			hookId: 'h1',
			payload: 'x',
			headers: headers(v1(nowSeconds - 5 * 60))
		});
		expect(calls).toHaveLength(1);
	});

	it('refuses, without calling the home, what can never be stored', async () => {
		const cases: [Parameters<typeof receiveHook>[1], string][] = [
			[{ agentId, hookId: 'h1', payload: 'x', headers: headers({}) }, 'invalid_arrival'],
			[{ agentId, hookId: 'h1', payload: '  ', headers: headers(v1()) }, 'invalid_arrival'],
			[
				{ agentId, hookId: 'h1', payload: 'x'.repeat(64 * 1024 + 1), headers: headers(v1()) },
				'too_large'
			],
			[
				{ agentId: 'not-an-agent', hookId: 'h1', payload: 'x', headers: headers(v1()) },
				'hook_not_found'
			],
			// The legacy hook answers only at its own URL, so its secret signs for no issued hook's URL.
			[{ agentId, hookId: 'legacy', payload: 'x', headers: headers(v1()) }, 'hook_not_found'],
			[{ agentId, hookId: '../h1', payload: 'x', headers: headers(v1()) }, 'hook_not_found']
		];
		for (const [input, reason] of cases) {
			const { deps, calls } = world();
			expect(await receiveHook(deps, input)).toMatchObject({ ok: false, reason });
			expect(calls).toEqual([]);
		}
	});

	it("passes on the home's refusals, each with its status", async () => {
		const statuses: Record<string, number> = {
			invalid_signature: 401,
			stale_signature: 401,
			hook_not_found: 404,
			conflict: 409,
			hook_revoked: 410,
			invalid_arrival: 400
		};
		for (const [reason, status] of Object.entries(statuses)) {
			const { deps } = world({ ok: false, reason } as HookReceived);
			const result = await receiveHook(deps, {
				agentId,
				hookId: 'h1',
				payload: 'x',
				headers: headers(v1())
			});
			expect(result).toMatchObject({ ok: false, reason });
			expect(hookRefusalStatus[reason as keyof typeof hookRefusalStatus]).toBe(status);
		}
		expect(hookRefusalStatus.too_large).toBe(413);
	});

	it('answers hook_not_found for a home that was never born', async () => {
		const { deps } = world(new AgentNotFoundError());
		expect(
			await receiveHook(deps, { agentId, hookId: 'h1', payload: 'x', headers: headers(v1()) })
		).toMatchObject({ ok: false, reason: 'hook_not_found' });
	});

	it('sends a legacy delivery from the legacy URL as one, with no hook id', async () => {
		const { deps, calls } = world();
		await receiveHook(deps, {
			agentId,
			hookId: null,
			payload: 'x',
			headers: headers({ 'x-webhook-signature': 'ab12' })
		});
		expect(calls[0].input).toMatchObject({
			hookId: null,
			delivery: { scheme: 'legacy', signature: 'ab12' }
		});
	});
});
