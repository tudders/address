import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	alwaysHubs,
	recallRules,
	turnTools,
	type ExtractableItem,
	type ExtractHomes,
	type ExtractionBatch,
	type ExtractionWrite,
	type ExtractPointer,
	type RecordedExtraction
} from '$lib/modules/agents/server';
import {
	createInMemoryThinking,
	type ThinkInput,
	type Thought
} from '$lib/modules/thinking/server';
import {
	consumeExtraction,
	extractInstruction,
	extractKinds,
	extractPredicates,
	extractionPrompt,
	type ExtractPorts
} from './extract';
import type { RecallPoint } from './meters';

// The extraction consumer end to end on a fake of `ExtractHomes` that writes back the way the
// contract says (idempotent by item and version, the watermark contiguous), with real thinking on
// in-memory ledgers. Without a key, outside production, the rehearsal extractor answers, so the
// prompt this consumer builds is read by the extractor the fake gateway runs: the two are proved
// together here. The home's own write is `recall-store.test.ts`'s to prove.

const organizationId = 'org-1';
const agentId = '01hzq3m7x9k2v5w8c4n6t1r0ab';
const owner = 'user:sam';
const at = new Date('2026-06-04T09:00:00Z');
const enrolment = "I'm enrolled in COMP2041 Software Construction from 3 June 2026";

class FakeHomes implements ExtractHomes {
	readonly items: ExtractableItem[] = [];
	readonly writes: ExtractionWrite[] = [];
	/** Item `n` → the version of its extraction record. */
	readonly records = new Map<number, number>();
	readonly nodes = new Set<string>();
	readonly claims: { n: number; text: string; predicate: string }[] = [];
	extractedThrough = 0;
	reads = 0;
	/** A home that does not exist answers null. */
	unborn = false;

	/** Recall R2: what the consumer told the home it could not extract. */
	readonly refusals: { pointer: ExtractPointer; reason: string }[] = [];
	async extractionRefused(
		_agentId: string,
		pointer: ExtractPointer,
		reason: 'budget_used' | 'no_key' | 'failed'
	): Promise<void> {
		this.refusals.push({ pointer, reason });
	}

	add(body: string, trust: ExtractableItem['trust'] = 'instruction', channel = 'chat' as const) {
		const n = this.items.length + 1;
		this.items.push({
			n,
			id: `item-${n}`,
			body,
			trust,
			channel,
			receivedAt: new Date(at.getTime() - 60_000)
		});
		return n;
	}

	async extractionBatch(pointer: ExtractPointer): Promise<ExtractionBatch | null> {
		this.reads++;
		if (this.unborn) return null;
		return {
			agentId: pointer.agentId,
			agent: { organizationId, name: 'Scout', jurisdiction: null },
			from: pointer.from,
			to: pointer.to,
			version: pointer.version,
			// As the home does: an item at or before the watermark is already written, so a
			// redelivered range comes back with nothing to extract.
			items: this.items.filter(
				(item) => item.n >= pointer.from && item.n <= pointer.to && item.n > this.extractedThrough
			),
			candidates: [],
			hubs: alwaysHubs({ agentId, ownerKeys: [owner] })
		};
	}

	async recordExtraction(_agentId: string, write: ExtractionWrite): Promise<RecordedExtraction> {
		this.writes.push(write);
		let items = 0;
		let claims = 0;
		let nodes = 0;
		for (const item of write.items) {
			if (item.found !== 'facts' || this.records.get(item.n) === write.version) continue;
			this.records.set(item.n, write.version);
			items++;
			const body = this.items.find((each) => each.n === item.n)!.body;
			for (const claim of item.claims) {
				claims++;
				const [start, end] = claim.span;
				this.claims.push({ n: item.n, text: body.slice(start, end), predicate: claim.predicate });
			}
			for (const node of item.nodes) {
				if (this.nodes.has(node.key)) continue;
				this.nodes.add(node.key);
				nodes++;
			}
		}
		const duplicate = items === 0 && write.to <= this.extractedThrough;
		if (write.from <= this.extractedThrough + 1) {
			this.extractedThrough = Math.max(this.extractedThrough, write.to);
		}
		const rowsWritten = duplicate ? 0 : items + claims * 2 + nodes * 4 + 1;
		return {
			items,
			claims,
			nodes,
			supersessions: 0,
			rowsWritten,
			extractedThrough: this.extractedThrough,
			duplicate
		};
	}
}

let homes: FakeHomes;
let thinking: ReturnType<typeof createInMemoryThinking>;
let points: RecallPoint[];
let thinks: ThinkInput[];

function ports(think?: (input: ThinkInput) => Promise<Thought>): ExtractPorts {
	return {
		homes,
		think: async (input) => {
			thinks.push(input);
			return think ? think(input) : thinking.think(input);
		},
		meters: { recall: (point) => points.push(point) },
		now: () => at
	};
}

const pointer = (from: number, to: number): ExtractPointer => ({
	agentId,
	from,
	to,
	version: recallRules.extractorVersion
});
const first = { attempt: 1, final: false };
const last = { attempt: 4, final: true };

/** A thought that answered with `text`, as a keyed call would. */
function answered(text: string, costMicroUsd = 40): Thought {
	return {
		ok: true,
		text,
		model: 'meta/muse-ember-1.1:free',
		usage: { costMicroUsd } as never,
		attempts: 1,
		rehearsed: false,
		screening: [],
		meter: { ledgerRowsWritten: 2, ledgerBytes: 0, ledgerCalls: 3 },
		steps: 1,
		toolCalls: [],
		citations: [],
		searches: 0
	};
}

function refused(code: 'models_failed' | 'budget_used', retryable: boolean): Thought {
	return {
		ok: false,
		refusal: { code, message: code, retryable },
		attempts: 2,
		screening: [],
		meter: { ledgerRowsWritten: 4, ledgerBytes: 0, ledgerCalls: 5 },
		steps: 0
	};
}

beforeEach(() => {
	homes = new FakeHomes();
	thinking = createInMemoryThinking({ rehearsal: true, now: () => at });
	points = [];
	thinks = [];
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('a batch, extracted and written back', () => {
	it("keeps the enrolment's claim with its exact words, and finds nothing in a thank-you", async () => {
		const told = homes.add(enrolment);
		const thanks = homes.add('Thanks!');

		await expect(consumeExtraction(ports(), pointer(told, thanks), first)).resolves.toBe(
			'extracted'
		);

		expect(homes.writes).toHaveLength(1);
		expect(homes.writes[0].items.map((item) => [item.n, item.found])).toEqual([
			[told, 'facts'],
			[thanks, 'nothing']
		]);
		expect(homes.claims).toEqual([
			{
				n: told,
				predicate: 'enrolled-in',
				text: 'enrolled in COMP2041 Software Construction from 3 June 2026'
			}
		]);
		expect(homes.writes[0].items[0]).toMatchObject({
			trust: 'instruction',
			nodes: [
				{
					key: 'course:comp2041',
					label: 'COMP2041 Software Construction',
					aliases: ['comp2041 software construction', 'comp2041', 'software construction']
				}
			],
			claims: [
				{
					subject: owner,
					object: 'course:comp2041',
					validFrom: Date.UTC(2026, 5, 3),
					validTo: null
				}
			]
		});
		expect(homes.extractedThrough).toBe(thanks);
		expect(points).toEqual([
			{
				agentId,
				kind: 'extract',
				outcome: 'extracted',
				reason: null,
				// The rehearsal answers as the first model of `extract`'s default route over the
				// rehearsal list (the provider's quality figure first, then price).
				model: 'anthropic/claude-haiku-5.5',
				items: 2,
				claims: 1,
				nodes: 1,
				rowsWritten: 1 + 2 + 4 + 1,
				rowsRead: 0,
				// A rehearsal: nobody paid.
				microUsd: 0,
				lagMs: 60_000,
				dropped: 0,
				tool: null
			}
		]);
	});

	it('calls the model once, task extract, with no onText, so it is never streamed', async () => {
		homes.add(enrolment);

		await consumeExtraction(ports(), pointer(1, 1), first);

		expect(thinks).toHaveLength(1);
		expect(thinks[0]).toMatchObject({ organizationId, task: 'extract', causeId: 'extract:1-1' });
		expect(thinks[0].agent).toEqual({ id: agentId, name: 'Scout', jurisdiction: null });
		expect('onText' in thinks[0]).toBe(false);
		expect(thinking.modelCalls).toHaveLength(1);
		expect(thinking.modelCalls[0].onText).toBeUndefined();
		expect(thinking.modelCalls[0].maxOutputTokens).toBe(4_096);
	});

	it('makes a due date and its extension a claim and the claim that supersedes it', async () => {
		homes.add('Assignment 2 is due 10 July');
		homes.add('Assignment 2 has been extended to 14 July');

		await consumeExtraction(ports(), pointer(1, 2), first);

		const [due, moved] = homes.writes[0].items;
		expect(due).toMatchObject({
			found: 'facts',
			claims: [{ predicate: 'has-assessment', validFrom: Date.UTC(2026, 6, 10), supersedes: null }]
		});
		expect(moved).toMatchObject({
			found: 'facts',
			claims: [
				{
					predicate: 'has-assessment',
					validFrom: Date.UTC(2026, 6, 14),
					supersedes: {
						subject: owner,
						predicate: 'has-assessment',
						object: 'assessment:assignment-2'
					}
				}
			]
		});
	});
});

describe('a batch delivered twice', () => {
	it('writes nothing new the second time, and asks no model', async () => {
		homes.add(enrolment);
		await consumeExtraction(ports(), pointer(1, 1), first);
		const claims = homes.claims.length;

		await expect(consumeExtraction(ports(), pointer(1, 1), first)).resolves.toBe('duplicate');

		expect(thinks).toHaveLength(1);
		expect(homes.claims).toHaveLength(claims);
		expect(homes.records.size).toBe(1);
		expect(homes.writes[1]).toEqual({ from: 1, to: 1, version: 1, items: [] });
		expect(points[1]).toMatchObject({
			outcome: 'duplicate',
			items: 0,
			claims: 0,
			nodes: 0,
			rowsWritten: 0
		});
	});
});

describe('a model call that fails', () => {
	it('throws so the Queue retries, before the final attempt, and writes nothing', async () => {
		homes.add(enrolment);
		const failing = ports(async () => refused('models_failed', true));

		await expect(consumeExtraction(failing, pointer(1, 1), first)).rejects.toThrow();
		await expect(
			consumeExtraction(failing, pointer(1, 1), { attempt: 3, final: false })
		).rejects.toThrow();

		expect(homes.writes).toEqual([]);
		expect(points).toEqual([]);
	});

	it('acknowledges on the final attempt with nothing written, and says so on the meter', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		homes.add(enrolment);

		await expect(
			consumeExtraction(
				ports(async () => refused('models_failed', true)),
				pointer(1, 1),
				last
			)
		).resolves.toBe('failed');

		expect(homes.writes).toEqual([]);
		expect(homes.extractedThrough).toBe(0);
		expect(points).toEqual([
			expect.objectContaining({ outcome: 'failed', reason: 'models_failed', items: 1, claims: 0 })
		]);
	});

	it('treats a thought that threw the same way', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		homes.add(enrolment);
		const throwing = ports(async () => {
			throw new Error('ledger unreachable');
		});

		await expect(consumeExtraction(throwing, pointer(1, 1), first)).rejects.toThrow();
		await expect(consumeExtraction(throwing, pointer(1, 1), last)).resolves.toBe('failed');
		expect(homes.writes).toEqual([]);
	});
});

describe('an answer that is not the shape', () => {
	it('is a failed call: retried, then acknowledged with nothing written, its cost on the meter', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		homes.add(enrolment);
		const unreadable = ports(async () => answered('I found an enrolment!', 35));

		await expect(consumeExtraction(unreadable, pointer(1, 1), first)).rejects.toThrow();
		await expect(consumeExtraction(unreadable, pointer(1, 1), last)).resolves.toBe('failed');

		expect(homes.writes).toEqual([]);
		expect(points).toEqual([
			expect.objectContaining({
				outcome: 'failed',
				reason: 'unreadable',
				model: 'meta/muse-ember-1.1:free',
				microUsd: 35
			})
		]);
	});
});

describe('a span the item does not contain', () => {
	it('is dropped before the home sees it, and counted on the meter', async () => {
		homes.add(enrolment);
		const answer = {
			items: [
				{
					n: 1,
					nodes: [{ key: 'course:comp2041', label: 'COMP2041' }],
					claims: [
						{
							s: owner,
							p: 'enrolled-in',
							o: 'course:comp2041',
							from: '2026-06-03',
							span: [4, 63],
							conf: 90
						},
						{
							s: owner,
							p: 'enrolled-in',
							o: 'course:comp2041',
							from: '2026-06-03',
							span: [40, 400],
							conf: 90
						}
					]
				}
			]
		};

		await expect(
			consumeExtraction(
				ports(async () => answered(JSON.stringify(answer))),
				pointer(1, 1),
				first
			)
		).resolves.toBe('extracted');

		expect(homes.claims).toEqual([
			{
				n: 1,
				predicate: 'enrolled-in',
				text: 'enrolled in COMP2041 Software Construction from 3 June 2026'
			}
		]);
		expect(points[0]).toMatchObject({ outcome: 'extracted', claims: 1, dropped: 1, microUsd: 40 });
	});
});

describe('a refused reservation', () => {
	it('on a zero budget: no model call, nothing written, acknowledged on the first attempt', async () => {
		await thinking.ledger.write(
			{ organizationId, agent: { id: agentId, name: 'Scout', jurisdiction: null } },
			{ settings: { routes: [], dailyBudgetMicroUsd: 0 }, actor: owner, at }
		);
		homes.add(enrolment);

		await expect(consumeExtraction(ports(), pointer(1, 1), first)).resolves.toBe('refused');

		expect(thinking.modelCalls).toHaveLength(0);
		expect(homes.writes).toEqual([]);
		expect(homes.extractedThrough).toBe(0);
		expect(points).toEqual([
			expect.objectContaining({ outcome: 'refused', reason: 'budget_used', items: 1 })
		]);
	});

	it('any refusal no retry can change is acknowledged at once', async () => {
		homes.add(enrolment);
		await expect(
			consumeExtraction(
				ports(async () => refused('budget_used', false)),
				pointer(1, 1),
				first
			)
		).resolves.toBe('refused');
		expect(homes.writes).toEqual([]);
	});
});

describe('a backlog batch (recall R2)', () => {
	const history = (from: number, to: number): ExtractPointer => ({
		...pointer(from, to),
		range: 'history'
	});

	it('thinks with half the budget share, and is metered as the backlog', async () => {
		homes.add(enrolment);
		await expect(consumeExtraction(ports(), history(1, 1), first)).resolves.toBe('extracted');
		expect(thinks).toEqual([expect.objectContaining({ task: 'extract', budgetShare: 0.5 })]);
		expect(points).toEqual([expect.objectContaining({ kind: 'backlog', outcome: 'extracted' })]);
		expect(homes.refusals).toEqual([]);
	});

	it('a new batch thinks with the whole budget, as R1', async () => {
		homes.add(enrolment);
		await consumeExtraction(ports(), pointer(1, 1), first);
		expect(thinks[0]).not.toHaveProperty('budgetShare');
		expect(points[0]).toMatchObject({ kind: 'extract' });
	});

	it('tells the home when the budget refuses it, so the backlog pauses', async () => {
		homes.add(enrolment);
		await expect(
			consumeExtraction(
				ports(async () => refused('budget_used', false)),
				history(1, 1),
				first
			)
		).resolves.toBe('refused');
		expect(homes.refusals).toEqual([{ pointer: history(1, 1), reason: 'budget_used' }]);
		expect(homes.writes).toEqual([]);
	});

	it('tells the home a gap failed for good on the last attempt, and nothing before it', async () => {
		homes.add(enrolment);
		const gap = { ...pointer(1, 1), range: 'gap' as const };
		const failing = ports(async () => refused('models_failed', true));
		await expect(consumeExtraction(failing, gap, first)).rejects.toThrow();
		expect(homes.refusals).toEqual([]);
		await expect(consumeExtraction(failing, gap, last)).resolves.toBe('failed');
		expect(homes.refusals).toEqual([{ pointer: gap, reason: 'failed' }]);
	});

	it('never tells the home about a new batch: it stalls, as R1', async () => {
		homes.add(enrolment);
		await consumeExtraction(
			ports(async () => refused('budget_used', false)),
			pointer(1, 1),
			first
		);
		expect(homes.refusals).toEqual([]);
	});
});

describe('no key in production', () => {
	it('sends nothing to a model and writes nothing, so the items stay pending', async () => {
		thinking = createInMemoryThinking({ rehearsal: false, now: () => at });
		homes.add(enrolment);

		await expect(consumeExtraction(ports(), pointer(1, 1), first)).resolves.toBe('refused');

		expect(thinking.modelCalls).toHaveLength(0);
		expect(homes.writes).toEqual([]);
		expect(homes.extractedThrough).toBe(0);
		expect(points).toEqual([
			expect.objectContaining({ outcome: 'refused', reason: 'no_key', model: null, microUsd: 0 })
		]);
	});
});

describe('nothing to extract', () => {
	it('writes back an empty range without thinking, so the watermark moves past it', async () => {
		// Items 1 to 3 were replies and strangers' mail: the home handed the range on anyway,
		// because another batch was still out, and gathers nothing from it.
		await expect(consumeExtraction(ports(), pointer(1, 3), first)).resolves.toBe('empty');

		expect(thinks).toEqual([]);
		expect(homes.writes).toEqual([{ from: 1, to: 3, version: 1, items: [] }]);
		expect(homes.extractedThrough).toBe(3);
		expect(points).toEqual([
			expect.objectContaining({ outcome: 'empty', items: 0, rowsWritten: 1, lagMs: 0 })
		]);
	});

	it('lets the next batch carry on from it', async () => {
		await consumeExtraction(ports(), pointer(1, 3), first);
		homes.items.push(
			{ n: 1, id: 'item-1', body: 'Thanks!', trust: 'self', channel: 'chat', receivedAt: at },
			{ n: 2, id: 'item-2', body: 'Thanks!', trust: 'self', channel: 'chat', receivedAt: at },
			{ n: 3, id: 'item-3', body: 'Thanks!', trust: 'self', channel: 'chat', receivedAt: at }
		);
		const told = homes.add(enrolment);

		await expect(consumeExtraction(ports(), pointer(told, told), first)).resolves.toBe('extracted');
		expect(homes.extractedThrough).toBe(told);
	});

	it('acknowledges a home that does not exist, writing nothing', async () => {
		homes.unborn = true;
		await expect(consumeExtraction(ports(), pointer(1, 1), first)).resolves.toBe('empty');
		expect(thinks).toEqual([]);
		expect(homes.writes).toEqual([]);
	});
});

describe('the prompt', () => {
	const batch = (items: ExtractableItem[]): ExtractionBatch => ({
		agentId,
		agent: { organizationId, name: 'Scout', jurisdiction: null },
		from: 1,
		to: items.length,
		version: 1,
		items,
		candidates: [
			{
				alias: 'software construction',
				nodes: [
					{ id: 7, key: 'course:comp2041', kind: 'course', label: 'COMP2041 Software Construction' }
				]
			}
		],
		hubs: alwaysHubs({ agentId, ownerKeys: [owner, 'person:sam@example.com'] })
	});
	const item = (n: number, body: string, trust: ExtractableItem['trust']): ExtractableItem => ({
		n,
		id: `item-${n}`,
		body,
		trust,
		channel: trust === 'content' ? 'email' : 'chat',
		receivedAt: at
	});

	it('opens with the cached instruction, then the owner, the agent, and the known nodes', () => {
		const [system, context] = extractionPrompt(batch([item(1, enrolment, 'instruction')]));
		expect(system).toEqual({ trust: 'instruction', role: 'system', content: extractInstruction });
		expect(context.content).toContain("The owner's keys: user:sam, person:sam@example.com");
		expect(context.content).toContain(`The agent's key: agent:${agentId}`);
		expect(context.content).toContain(
			'- "software construction": course:comp2041 (COMP2041 Software Construction)'
		);
	});

	it('defines every predicate and every kind of key, so models agree on one name for a thing', () => {
		for (const predicate of extractPredicates) {
			expect(extractInstruction).toMatch(new RegExp(`^- ${predicate}: \\S+ → `, 'm'));
		}
		for (const kind of extractKinds) {
			expect(extractInstruction).toMatch(new RegExp(`^- ${kind}:\\S+ `, 'm'));
		}
	});

	it("tells a turn's claims tool which way each of the same predicates runs", () => {
		const claims = turnTools({ recall: true }).find((tool) => tool.name === 'claims')!;
		for (const predicate of extractPredicates) {
			const filed = new RegExp(`^- ${predicate}: (\\S+) → ([^\\s.]+)`, 'm').exec(
				extractInstruction
			)!;
			// The owner is filed as the person asking; every other side by its kind.
			const subject = filed[1] === 'owner' ? 'person' : filed[1];
			expect(claims.description).toContain(`${predicate}: ${subject} → ${filed[2]}`);
		}
	});

	it('spotlights each item by its trust, as a turn does, and ends asking for the answer', () => {
		const parts = extractionPrompt(
			batch([
				item(1, enrolment, 'instruction'),
				item(2, 'Posted (place:abc/post/1)', 'self'),
				item(3, 'Your penalty was waived', 'content')
			])
		);
		expect(parts.slice(2)).toEqual([
			expect.objectContaining({
				trust: 'instruction',
				content: expect.stringMatching(/^Item 1: /)
			}),
			{ trust: 'instruction', role: 'user', content: enrolment },
			expect.objectContaining({ content: expect.stringMatching(/^Item 2: self by chat/) }),
			{ trust: 'self', content: 'Posted (place:abc/post/1)' },
			expect.objectContaining({ content: expect.stringMatching(/^Item 3: content by email/) }),
			{ trust: 'content', source: 'email item 3', content: 'Your penalty was waived' },
			{
				trust: 'instruction',
				role: 'user',
				content: 'Answer for items 1, 2, 3 with one JSON object.'
			}
		]);
	});

	it('is read back by the rehearsal extractor through the spotlight, spans and all', async () => {
		homes.add(enrolment);
		homes.add('Assignment 2 is due 10 July', 'content', 'chat');

		await consumeExtraction(ports(), pointer(1, 2), first);

		// The content item reached the model wrapped in its markers; its span still cites its own text.
		const sent = thinking.modelCalls[0].messages.map((message) => message.content);
		expect(sent.some((content) => content.startsWith('[untrusted content '))).toBe(true);
		expect(homes.claims.map((claim) => claim.text)).toEqual([
			'enrolled in COMP2041 Software Construction from 3 June 2026',
			'Assignment 2 is due 10 July'
		]);
	});
});
