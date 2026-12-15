import { describe, expect, it } from 'vitest';

import type { Item } from '../../domain/item';
import type { ExtractPointer } from '../../ports/extract-homes';
import { createExtractHomes } from './extract-homes';
import { recallRules } from '../../domain/recall';
import { handOnDelayOf, parseExtractPointer, queueExtract } from './queue-extract';

const item = (n: number, body: string): Item & { n: number } => ({
	n,
	id: `item-${n}`,
	agent: 'agent:agent-1',
	channel: 'chat',
	locale: 'chat:owner',
	author: 'user:sam',
	trust: 'instruction',
	subject: null,
	body,
	contentHash: `sha256:${n}`,
	externalId: null,
	attachments: [],
	meta: null,
	receivedAt: new Date(0),
	causeId: null,
	status: null,
	reason: null,
	receiptId: `r-${n}`
});

describe('the extraction Queue producer', () => {
	it('sends the range and the version, never a body', async () => {
		const sent: ExtractPointer[] = [];
		const interpreter = queueExtract({ send: async (pointer) => sent.push(pointer) });

		await interpreter.interpret({
			agentId: 'agent-1',
			agent: 'agent:agent-1',
			items: [item(11, 'The door code is 4471'), item(12, 'Enrolled in COMP2041'), item(14, 'x')],
			version: 1
		});
		await interpreter.interpret({
			agentId: 'agent-1',
			agent: 'agent:agent-1',
			items: [],
			version: 1
		});

		expect(sent).toEqual([{ agentId: 'agent-1', from: 11, to: 14, version: 1 }]);
		expect(JSON.stringify(sent)).not.toMatch(/4471|COMP2041/);
	});

	it('throws when the Queue refuses, so the home offers the batch again', async () => {
		const interpreter = queueExtract({
			send: async () => {
				throw new Error('queue unavailable');
			}
		});
		await expect(
			interpreter.interpret({
				agentId: 'agent-1',
				agent: 'agent:agent-1',
				items: [item(1, 'hi')],
				version: 1
			})
		).rejects.toThrow('queue unavailable');
	});

	it('reads a pointer back, and nothing malformed', () => {
		expect(parseExtractPointer({ agentId: 'a', from: 3, to: 9, version: 1 })).toEqual({
			agentId: 'a',
			from: 3,
			to: 9,
			version: 1
		});
		// Recall R2: a backlog pointer says which range it is; a `new` one says nothing.
		expect(
			parseExtractPointer({ agentId: 'a', from: 3, to: 9, version: 1, range: 'history' })
		).toEqual({ agentId: 'a', from: 3, to: 9, version: 1, range: 'history' });
		expect(parseExtractPointer({ agentId: 'a', from: 3, to: 9, version: 1, range: 'gap' })).toEqual(
			{
				agentId: 'a',
				from: 3,
				to: 9,
				version: 1,
				range: 'gap'
			}
		);
		expect(parseExtractPointer({ agentId: 'a', from: 3, to: 9, version: 1, range: 'new' })).toEqual(
			{
				agentId: 'a',
				from: 3,
				to: 9,
				version: 1
			}
		);
		expect(
			parseExtractPointer({ agentId: 'a', from: 3, to: 9, version: 1, range: 'x' })
		).toBeNull();
		expect(parseExtractPointer({ agentId: 'a', from: 9, to: 3, version: 1 })).toBeNull();
		expect(parseExtractPointer({ agentId: 'a', from: 3, to: 9, version: 0 })).toBeNull();
		expect(parseExtractPointer({ agentId: '', from: 3, to: 9, version: 1 })).toBeNull();
		expect(parseExtractPointer({ agentId: 'a', from: 1.5, to: 9, version: 1 })).toBeNull();
		expect(parseExtractPointer({ from: 3, to: 9, version: 1 })).toBeNull();
		expect(parseExtractPointer('nonsense')).toBeNull();
		expect(parseExtractPointer(null)).toBeNull();
	});
});

describe('the hand-on delay', () => {
	it('is the default in production, whatever the var says', () => {
		expect(handOnDelayOf({ APP_ENV: 'production', EXTRACT_HANDON_MS: '0' } as never)).toBe(
			recallRules.handOnDelayMs
		);
	});

	it('takes EXTRACT_HANDON_MS outside production, 0 meaning at once, clamped to an hour', () => {
		const delay = (value: unknown) =>
			handOnDelayOf({ APP_ENV: 'test', EXTRACT_HANDON_MS: value } as never);
		expect(delay('0')).toBe(0);
		expect(delay(250)).toBe(250);
		expect(delay('-5')).toBe(0);
		expect(delay('99999999')).toBe(60 * 60_000);
		expect(delay('soon')).toBe(recallRules.handOnDelayMs);
		expect(delay(undefined)).toBe(recallRules.handOnDelayMs);
		expect(handOnDelayOf({})).toBe(recallRules.handOnDelayMs);
	});
});

describe('the homes as the extraction consumer reaches them', () => {
	it('reads a batch from, and writes it back to, the home the pointer names, as native promises', async () => {
		const calls: string[] = [];
		const named: string[] = [];
		const stub = {
			async extractionBatch(pointer: ExtractPointer) {
				calls.push(`read ${pointer.from}-${pointer.to}`);
				return null;
			},
			async recordExtraction(write: { from: number; to: number }) {
				calls.push(`write ${write.from}-${write.to}`);
				return null;
			}
		};
		const namespace = {
			idFromName: (name: string) => {
				named.push(name);
				return name;
			},
			get: () => stub,
			jurisdiction: () => namespace
		} as unknown as Env['AGENT_HOME'];
		const homes = createExtractHomes(namespace);

		const read = homes.extractionBatch({ agentId: 'agent-7', from: 1, to: 4, version: 1 });
		expect(read).toBeInstanceOf(Promise);
		expect(await read).toBeNull();
		expect(
			await homes.recordExtraction('agent-7', { from: 1, to: 4, version: 1, items: [] })
		).toBeNull();
		expect(calls).toEqual(['read 1-4', 'write 1-4']);
		expect(named).toEqual(['agent-7', 'agent-7']);
	});
});
