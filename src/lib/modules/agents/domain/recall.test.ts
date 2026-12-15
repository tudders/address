import { describe, expect, it } from 'vitest';

import {
	advanceWatermark,
	alwaysHubs,
	changeRecallSettings,
	defaultStoredRecallSettings,
	droppedCount,
	extractionPolicy,
	isAlwaysHub,
	isNodeKey,
	itemExtractionOf,
	normaliseAlias,
	parseExtractionAnswer,
	recallRules,
	recallDateOf,
	recallOffered,
	recallSettingsOf,
	storedRecallSettingsOf,
	validateExtraction,
	type ClaimView,
	type ExtractionBatch,
	type ExtractionSubject,
	type ItemWrite,
	type NodeView
} from './recall';

const agentId = '01hzq3m7x9k2v5w8c4n6t1r0ab';
const owner = 'user:sam';
const ownerMail = 'person:sam@example.com';
const enrolment = "I'm enrolled in COMP2041 Software Construction from 3 June 2026";
const due = 'Assignment 2 is due 10 July';
const extended = 'Assignment 2 has been extended to 14 July';
const thanks = 'Thanks!';

function spanOf(body: string, text: string): [number, number] {
	const start = body.indexOf(text);
	if (start < 0) throw new Error(`"${text}" is not in "${body}"`);
	return [start, start + text.length];
}

function batchOf(...bodies: string[]): ExtractionBatch {
	return {
		agentId,
		agent: { organizationId: 'org-a', name: 'Scout', jurisdiction: null },
		from: 11,
		to: 10 + bodies.length,
		version: recallRules.extractorVersion,
		items: bodies.map((body, index) => ({
			n: 11 + index,
			id: `item-${11 + index}`,
			body,
			trust: 'instruction',
			channel: 'chat',
			receivedAt: new Date('2026-06-01T09:00:00Z')
		})),
		candidates: [],
		hubs: alwaysHubs({ agentId, ownerKeys: [owner, ownerMail] })
	};
}

const comp2041 = {
	key: 'course:comp2041',
	label: 'COMP2041 Software Construction',
	aliases: ['COMP2041', 'Software Construction']
};

function enrolledClaim(overrides: Record<string, unknown> = {}) {
	return {
		s: owner,
		p: 'enrolled-in',
		o: 'course:comp2041',
		from: '2026-06-03',
		span: spanOf(enrolment, 'enrolled in COMP2041 Software Construction from 3 June 2026'),
		conf: 90,
		...overrides
	};
}

function extracted(write: { items: readonly ItemWrite[] }, n: number) {
	const item = write.items.find((each) => each.n === n);
	if (!item || item.found !== 'facts') throw new Error(`item ${n} found nothing`);
	return item;
}

function validated(batch: ExtractionBatch, answer: unknown) {
	const result = validateExtraction(batch, answer);
	if (!result.ok) throw new Error(`refused: ${result.reason}`);
	return result;
}

describe('the rules recall keeps to', () => {
	it('caps each item, each read, each hop, each tool, and each batch', () => {
		expect(recallRules).toMatchObject({
			claimsPerItem: 4,
			nodesPerItem: 6,
			topicsPerRead: 2,
			degreeCap: 1000,
			toolRows: 20,
			toolCallsPerTurn: 12,
			batch: 20,
			extractorVersion: 1,
			intervalPredicates: ['enrolled-in']
		});
	});
});

describe('normalising a name into an alias', () => {
	it('lower-cases it', () => {
		expect(normaliseAlias('COMP2041')).toBe('comp2041');
	});

	it('collapses and trims whitespace', () => {
		expect(normaliseAlias('  Software \n\t Construction ')).toBe('software construction');
	});

	it('removes diacritics', () => {
		expect(normaliseAlias('Zoë Müller')).toBe('zoe muller');
		expect(normaliseAlias('Ångström Café')).toBe('angstrom cafe');
	});

	it('folds compatibility forms, so full-width letters read as plain ones', () => {
		expect(normaliseAlias('ＣＯＭＰ２０４１')).toBe('comp2041');
	});

	it('trims surrounding punctuation but keeps what is inside the name', () => {
		expect(normaliseAlias('"Software Construction."')).toBe('software construction');
		expect(normaliseAlias('(COMP2041),')).toBe('comp2041');
		expect(normaliseAlias("O'Brien's Algorithms!")).toBe("o'brien's algorithms");
		expect(normaliseAlias('C#')).toBe('c#');
	});

	it('is empty when nothing but punctuation and space is left', () => {
		expect(normaliseAlias(' -- ... ')).toBe('');
	});
});

describe('which items are extracted', () => {
	const r1 = defaultStoredRecallSettings;
	const subject = (
		trust: ExtractionSubject['trust'],
		actionId: string | null = null,
		channel = 'email',
		n = 50
	): ExtractionSubject => ({ trust, actionId, channel, n });

	it("extracts an instruction: an owner's chat message, an owner's mail, an instructing webhook", () => {
		expect(extractionPolicy(subject('instruction', null, 'chat'), r1)).toEqual({ extract: true });
		expect(extractionPolicy(subject('instruction'), r1)).toEqual({ extract: true });
		expect(extractionPolicy(subject('instruction', null, 'webhook'), r1)).toEqual({
			extract: true
		});
	});

	it("extracts an action's item, though the agent wrote it", () => {
		expect(extractionPolicy(subject('self', 'act-1', 'chat'), r1)).toEqual({ extract: true });
	});

	it("does not extract the agent's own plain reply, whatever the settings", () => {
		const all = changeRecallSettings(
			r1,
			{ content: { email: true, webhook: true } },
			{ newest: 0, at: 1, by: 'user:sam' }
		);
		for (const settings of [r1, all]) {
			expect(extractionPolicy(subject('self', null, 'chat'), settings)).toEqual({
				extract: false,
				reason: 'self'
			});
		}
	});

	it("does not extract a stranger's mail or a content webhook by default (R1)", () => {
		expect(extractionPolicy(subject('content'), r1)).toEqual({ extract: false, reason: 'content' });
		expect(extractionPolicy(subject('content', null, 'webhook'), r1)).toEqual({
			extract: false,
			reason: 'content'
		});
	});

	it('extracts content on a channel the owner turned on, only what arrived after', () => {
		const mail = changeRecallSettings(
			r1,
			{ content: { email: true } },
			{ newest: 40, at: 1, by: 'user:sam' }
		);
		expect(mail.contentSince).toEqual({ email: 40, webhook: null });
		expect(extractionPolicy(subject('content', null, 'email', 41), mail)).toEqual({
			extract: true
		});
		// Mail that arrived while the switch was off stays unread by any model.
		expect(extractionPolicy(subject('content', null, 'email', 40), mail).extract).toBe(false);
		// The other channel is still off.
		expect(extractionPolicy(subject('content', null, 'webhook', 41), mail).extract).toBe(false);
		// Turned off: nothing more, and turned on again the mark is renewed.
		const off = changeRecallSettings(
			mail,
			{ content: { email: false } },
			{
				newest: 60,
				at: 2,
				by: 'user:sam'
			}
		);
		expect(extractionPolicy(subject('content', null, 'email', 61), off).extract).toBe(false);
		const again = changeRecallSettings(
			off,
			{ content: { email: true } },
			{
				newest: 70,
				at: 3,
				by: 'user:sam'
			}
		);
		expect(again.contentSince.email).toBe(70);
		expect(extractionPolicy(subject('content', null, 'email', 65), again).extract).toBe(false);
		expect(extractionPolicy(subject('content', null, 'email', 71), again).extract).toBe(true);
	});
});

describe('the owner settings', () => {
	it('default to R1: recall on, history off, mail from others off, content webhooks off', () => {
		expect(storedRecallSettingsOf(undefined)).toEqual(defaultStoredRecallSettings);
		expect(recallSettingsOf(defaultStoredRecallSettings)).toEqual({
			on: true,
			history: false,
			content: { email: false, webhook: false }
		});
	});

	it('read back what was stored, and read anything unreadable as the default', () => {
		const changed = changeRecallSettings(
			defaultStoredRecallSettings,
			{ on: false, history: true, content: { webhook: true } },
			{ newest: 9, at: 1000, by: 'user:sam' }
		);
		expect(storedRecallSettingsOf(JSON.stringify(changed))).toEqual(changed);
		expect(changed).toMatchObject({
			on: false,
			history: true,
			content: { email: false, webhook: true },
			contentSince: { email: null, webhook: 9 },
			updatedAt: 1000,
			updatedBy: 'user:sam'
		});
		expect(storedRecallSettingsOf('not json')).toEqual(defaultStoredRecallSettings);
		expect(storedRecallSettingsOf(7)).toEqual(defaultStoredRecallSettings);
	});

	it('never read a content channel as on without the mark it starts after', () => {
		expect(
			storedRecallSettingsOf(JSON.stringify({ content: { email: true }, contentSince: {} })).content
				.email
		).toBe(false);
	});

	it("offer recall to a member's chat and the owner's mail, never to a hook, and none when off", () => {
		const on = { on: true };
		expect(recallOffered(on, { channel: 'chat', trust: 'instruction', author: 'user:sam' })).toBe(
			true
		);
		expect(
			recallOffered(on, { channel: 'email', trust: 'instruction', author: 'person:sam@x.org' })
		).toBe(true);
		expect(
			recallOffered(on, { channel: 'webhook', trust: 'instruction', author: 'hook:h-1' })
		).toBe(false);
		expect(
			recallOffered(on, { channel: 'email', trust: 'content', author: 'person:eve@x.org' })
		).toBe(false);
		expect(
			recallOffered({ on: false }, { channel: 'chat', trust: 'instruction', author: 'user:sam' })
		).toBe(false);
	});
});

describe('the always-hubs', () => {
	it("are the owner's keys and the agent itself", () => {
		const hubs = alwaysHubs({ agentId, ownerKeys: [owner, ownerMail] });
		expect(hubs).toEqual([owner, ownerMail, `agent:${agentId}`]);
		expect(isAlwaysHub(`agent:${agentId}`, hubs)).toBe(true);
		expect(isAlwaysHub('course:comp2041', hubs)).toBe(false);
	});
});

describe('node keys', () => {
	it('are <kind>:<id> with a lower-case kind', () => {
		expect(isNodeKey('course:comp2041')).toBe(true);
		expect(isNodeKey('person:sam@example.com')).toBe(true);
		expect(isNodeKey('Course:comp2041')).toBe(false);
		expect(isNodeKey('comp2041')).toBe(false);
		expect(isNodeKey('course:')).toBe(false);
		expect(isNodeKey('course:software construction')).toBe(false);
	});
});

describe('dates in an answer', () => {
	it('reads an ISO date as midnight UTC', () => {
		expect(recallDateOf('2026-06-03')).toBe(Date.UTC(2026, 5, 3));
	});

	it('reads a date-time, with or without a zone (UTC when none)', () => {
		expect(recallDateOf('2026-07-10T23:59:00Z')).toBe(Date.UTC(2026, 6, 10, 23, 59));
		expect(recallDateOf('2026-07-10T23:59')).toBe(Date.UTC(2026, 6, 10, 23, 59));
		expect(recallDateOf('2026-07-11T09:59:00+10:00')).toBe(Date.UTC(2026, 6, 10, 23, 59));
	});

	it('refuses anything else, and a day that is not in the calendar', () => {
		expect(recallDateOf('3 June 2026')).toBeNull();
		expect(recallDateOf('2026-02-30')).toBeNull();
		expect(recallDateOf('2026-13-01')).toBeNull();
		expect(recallDateOf('')).toBeNull();
	});
});

describe("reading the extractor's answer", () => {
	it('reads the answer as text, fenced or not, or as a parsed object', () => {
		const answer = { items: [{ n: 11, nodes: [], claims: [] }] };
		expect(parseExtractionAnswer(JSON.stringify(answer))).toEqual(answer);
		expect(parseExtractionAnswer(`\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``)).toEqual(answer);
		expect(parseExtractionAnswer(answer)).toEqual(answer);
	});

	it('refuses what is not the shape', () => {
		expect(parseExtractionAnswer('I found a course.')).toBeNull();
		expect(parseExtractionAnswer('{not json')).toBeNull();
		expect(parseExtractionAnswer({ claims: [] })).toBeNull();
		expect(parseExtractionAnswer(null)).toBeNull();
		expect(validateExtraction(batchOf(enrolment), 'no')).toEqual({
			ok: false,
			reason: 'unreadable'
		});
	});
});

describe('validating an extraction', () => {
	it('keeps a message as a dated fact citing its words, and a node both names resolve to', () => {
		const batch = batchOf(enrolment);
		const { write, dropped } = validated(batch, {
			items: [{ n: 11, nodes: [comp2041], claims: [enrolledClaim()] }]
		});
		expect(write).toMatchObject({ from: 11, to: 11, version: 1 });
		const item = extracted(write, 11);
		expect(item.trust).toBe('instruction');
		expect(item.nodes).toEqual([
			{
				key: 'course:comp2041',
				kind: 'course',
				label: 'COMP2041 Software Construction',
				aliases: ['comp2041 software construction', 'comp2041', 'software construction']
			}
		]);
		expect(item.claims).toEqual([
			{
				subject: owner,
				predicate: 'enrolled-in',
				object: 'course:comp2041',
				value: null,
				validFrom: Date.UTC(2026, 5, 3),
				validTo: null,
				supersedes: null,
				span: spanOf(enrolment, 'enrolled in COMP2041 Software Construction from 3 June 2026'),
				confidence: 90
			}
		]);
		expect(Object.values(dropped.claims).every((count) => count === 0)).toBe(true);
	});

	it('keeps a claim whose span is only part of the message', () => {
		const { write } = validated(batchOf(enrolment), {
			items: [
				{
					n: 11,
					nodes: [comp2041],
					claims: [enrolledClaim({ span: spanOf(enrolment, 'COMP2041') })]
				}
			]
		});
		expect(extracted(write, 11).claims).toHaveLength(1);
	});

	it('writes nothing for a message that names nothing', () => {
		const { write } = validated(batchOf(thanks), { items: [{ n: 11, nodes: [], claims: [] }] });
		expect(write.items).toEqual([{ n: 11, found: 'nothing' }]);
	});

	it('treats an item the answer leaves out as one that named nothing', () => {
		const { write } = validated(batchOf(enrolment, thanks), {
			items: [{ n: 11, nodes: [comp2041], claims: [enrolledClaim()] }]
		});
		expect(write.items.map((item) => [item.n, item.found])).toEqual([
			[11, 'facts'],
			[12, 'nothing']
		]);
	});

	it('drops a claim whose span is not in the message, and counts it', () => {
		const { write, dropped } = validated(batchOf(enrolment), {
			items: [
				{
					n: 11,
					nodes: [comp2041],
					claims: [
						enrolledClaim({ span: [40, 400] }),
						enrolledClaim({ span: [-1, 5] }),
						enrolledClaim({ span: [20, 20] }),
						enrolledClaim({ span: [30, 10] }),
						enrolledClaim({ span: [4.5, 10] }),
						enrolledClaim({ span: spanOf(enrolment, ' ') }),
						enrolledClaim({ span: 'enrolled in COMP2041' })
					]
				}
			]
		});
		expect(write.items).toEqual([
			{
				n: 11,
				found: 'facts',
				trust: 'instruction',
				nodes: [expect.objectContaining({ key: 'course:comp2041' })],
				claims: []
			}
		]);
		expect(dropped.claims.span).toBe(7);
		expect(droppedCount(dropped)).toBe(7);
	});

	describe('a claim that quotes its words instead of counting them', () => {
		const quoted = (quote: unknown, more: Record<string, unknown> = {}) =>
			validated(batchOf(enrolment), {
				items: [
					{
						n: 11,
						nodes: [comp2041],
						claims: [{ ...enrolledClaim({ span: undefined }), quote, ...more }]
					}
				]
			});
		const words = 'enrolled in COMP2041 Software Construction from 3 June 2026';

		it('is cited where its words are in the message', () => {
			const { write } = quoted(words);
			expect(extracted(write, 11).claims[0].span).toEqual(spanOf(enrolment, words));
		});

		it('is cited where its words are even when their case differs', () => {
			const { write } = quoted(words.toUpperCase());
			expect(extracted(write, 11).claims[0].span).toEqual(spanOf(enrolment, words));
		});

		it('is cited at the first place its words occur', () => {
			const twice = 'COMP2041 again: COMP2041';
			const { write } = validated(batchOf(twice), {
				items: [
					{
						n: 11,
						nodes: [comp2041],
						claims: [{ ...enrolledClaim({ span: undefined }), quote: 'COMP2041' }]
					}
				]
			});
			expect(extracted(write, 11).claims[0].span).toEqual([0, 8]);
		});

		it('trusts the quote over a span that counts wrongly', () => {
			const { write } = quoted(words, { span: [86, 172] });
			expect(extracted(write, 11).claims[0].span).toEqual(spanOf(enrolment, words));
		});

		it('is dropped, and counted, when its words are not in the message', () => {
			for (const quote of ['enrolled in COMP2521', '', '   ', 42]) {
				const { write, dropped } = quoted(quote);
				expect(extracted(write, 11).claims).toEqual([]);
				expect(dropped.claims.span).toBe(1);
			}
		});
	});

	it('drops a claim about an item that is not in the batch', () => {
		const { write, dropped } = validated(batchOf(enrolment), {
			items: [{ n: 99, nodes: [comp2041], claims: [enrolledClaim()] }]
		});
		expect(write.items).toEqual([{ n: 11, found: 'nothing' }]);
		expect(dropped.claims.unknown_item).toBe(1);
		expect(dropped.nodes.unknown_item).toBe(1);
	});

	it('drops a mention of an always-hub, which carries no information', () => {
		const { write, dropped } = validated(batchOf(enrolment), {
			items: [
				{
					n: 11,
					nodes: [comp2041],
					claims: [
						enrolledClaim(),
						enrolledClaim({ s: 'course:comp2041', p: 'mentions', o: owner }),
						enrolledClaim({ s: 'course:comp2041', p: 'mentions', o: `agent:${agentId}` })
					]
				}
			]
		});
		expect(extracted(write, 11).claims.map((claim) => claim.predicate)).toEqual(['enrolled-in']);
		expect(dropped.claims.hub_mention).toBe(2);
	});

	it('leaves an always-hub out of the nodes an item names', () => {
		const { write } = validated(batchOf(enrolment), {
			items: [{ n: 11, nodes: [{ key: owner }, comp2041], claims: [enrolledClaim()] }]
		});
		expect(extracted(write, 11).nodes.map((node) => node.key)).toEqual(['course:comp2041']);
	});

	it('drops a claim whose dates do not parse, or that ends before it begins', () => {
		const { dropped } = validated(batchOf(enrolment), {
			items: [
				{
					n: 11,
					nodes: [comp2041],
					claims: [
						enrolledClaim({ from: '3 June 2026' }),
						enrolledClaim({ to: 'August' }),
						enrolledClaim({ from: '2026-06-03', to: '2026-06-01' })
					]
				}
			]
		});
		expect(dropped.claims.date).toBe(3);
	});

	it('leaves an enrolment open, and closes a point event on the day it happened', () => {
		const batch = batchOf(due);
		const assignment = { key: 'assessment:comp2041-ass2', label: 'Assignment 2' };
		const { write } = validated(batch, {
			items: [
				{
					n: 11,
					nodes: [comp2041, assignment],
					claims: [
						{
							s: 'course:comp2041',
							p: 'has-assessment',
							o: assignment.key,
							from: '2026-07-10',
							span: spanOf(due, due),
							conf: 80
						},
						enrolledClaim({ span: spanOf(due, 'Assignment 2'), to: null }),
						enrolledClaim({ span: spanOf(due, 'Assignment 2'), to: '2026-08-30' })
					]
				}
			]
		});
		const claims = extracted(write, 11).claims;
		expect(claims.map((claim) => [claim.predicate, claim.validFrom, claim.validTo])).toEqual([
			['has-assessment', Date.UTC(2026, 6, 10), Date.UTC(2026, 6, 10)],
			['enrolled-in', Date.UTC(2026, 5, 3), null],
			['enrolled-in', Date.UTC(2026, 5, 3), Date.UTC(2026, 7, 30)]
		]);
	});

	it('keeps what a changed fact supersedes', () => {
		const assignment = { key: 'assessment:comp2041-ass2', label: 'Assignment 2' };
		const { write } = validated(batchOf(due, extended), {
			items: [
				{
					n: 11,
					nodes: [assignment],
					claims: [
						{
							s: assignment.key,
							p: 'due',
							v: '2026-07-10',
							from: '2026-07-10',
							span: spanOf(due, 'due 10 July'),
							conf: 90
						}
					]
				},
				{
					n: 12,
					nodes: [assignment],
					claims: [
						{
							s: assignment.key,
							p: 'due',
							v: '2026-07-14',
							from: '2026-07-14',
							supersedes: { s: assignment.key, p: 'due' },
							span: spanOf(extended, 'extended to 14 July'),
							conf: 90
						}
					]
				}
			]
		});
		expect(extracted(write, 11).claims[0].supersedes).toBeNull();
		expect(extracted(write, 12).claims[0]).toMatchObject({
			value: '2026-07-14',
			object: null,
			supersedes: { subject: assignment.key, predicate: 'due', object: null }
		});
	});

	it('drops a claim that is not the shape', () => {
		const { dropped } = validated(batchOf(enrolment), {
			items: [
				{
					n: 11,
					nodes: [comp2041],
					claims: [
						enrolledClaim({ s: 'COMP2041' }),
						enrolledClaim({ p: 'Enrolled In' }),
						enrolledClaim({ v: '3' }),
						enrolledClaim({ o: undefined }),
						enrolledClaim({ conf: 'high' }),
						enrolledClaim({ supersedes: { s: 'nobody' } }),
						'enrolled'
					]
				}
			]
		});
		expect(dropped.claims.shape).toBe(7);
	});

	it('drops a claim on a node it neither names nor was given', () => {
		const { dropped } = validated(batchOf(enrolment), {
			items: [{ n: 11, nodes: [], claims: [enrolledClaim()] }]
		});
		expect(dropped.claims.unknown_node).toBe(1);
	});

	it('accepts a claim on a candidate node the batch was given', () => {
		const batch: ExtractionBatch = {
			...batchOf(enrolment),
			candidates: [
				{
					alias: 'comp2041',
					nodes: [{ id: 7, key: 'course:comp2041', kind: 'course', label: 'COMP2041' }]
				}
			]
		};
		const { write } = validated(batch, {
			items: [{ n: 11, nodes: [], claims: [enrolledClaim()] }]
		});
		expect(extracted(write, 11)).toMatchObject({ nodes: [], claims: [{ subject: owner }] });
	});

	it('clamps confidence to 0–100', () => {
		const { write } = validated(batchOf(enrolment), {
			items: [
				{
					n: 11,
					nodes: [comp2041],
					claims: [
						enrolledClaim({ conf: 140 }),
						enrolledClaim({ conf: -5 }),
						enrolledClaim({ conf: 72.6 })
					]
				}
			]
		});
		expect(extracted(write, 11).claims.map((claim) => claim.confidence)).toEqual([100, 0, 73]);
	});

	it('keeps at most four claims and six nodes per item, and counts the rest', () => {
		const nodes = Array.from({ length: 8 }, (_, index) => ({ key: `course:c${index}` }));
		const claims = Array.from({ length: 6 }, () => enrolledClaim({ o: 'course:c0' }));
		const { write, dropped } = validated(batchOf(enrolment), { items: [{ n: 11, nodes, claims }] });
		const item = extracted(write, 11);
		expect(item.nodes).toHaveLength(recallRules.nodesPerItem);
		expect(item.claims).toHaveLength(recallRules.claimsPerItem);
		expect(dropped.nodes.cap).toBe(2);
		expect(dropped.claims.cap).toBe(2);
	});

	it('drops a node whose key is not <kind>:<id>', () => {
		const { write, dropped } = validated(batchOf(enrolment), {
			items: [
				{
					n: 11,
					nodes: [{ key: 'COMP2041' }, { key: 'Course:comp2041' }, { label: 'x' }, comp2041],
					claims: []
				}
			]
		});
		expect(extracted(write, 11).nodes.map((node) => node.key)).toEqual(['course:comp2041']);
		expect(dropped.nodes.key).toBe(3);
	});

	it('merges a node named twice in one item', () => {
		const { write } = validated(batchOf(enrolment), {
			items: [
				{
					n: 11,
					nodes: [
						{ key: 'course:comp2041', aliases: ['COMP2041'] },
						{ key: 'course:comp2041', label: 'Software Construction', aliases: ['comp2041'] }
					],
					claims: []
				}
			]
		});
		expect(extracted(write, 11).nodes).toEqual([
			{
				key: 'course:comp2041',
				kind: 'course',
				label: 'Software Construction',
				aliases: ['comp2041', 'software construction']
			}
		]);
	});
});

describe("an item's extraction state", () => {
	const node: NodeView = { id: 7, key: 'course:comp2041', kind: 'course', label: 'COMP2041' };
	const claim: ClaimView = {
		id: 1,
		subject: { id: 1, key: owner, kind: 'user', label: 'Sam' },
		predicate: 'enrolled-in',
		object: node,
		value: null,
		validFrom: '2026-06-03T00:00:00.000Z',
		validTo: null,
		supersededBy: null,
		span: {
			start: 4,
			end: 63,
			text: 'enrolled in COMP2041 Software Construction from 3 June 2026'
		},
		trust: 'instruction',
		confidence: 90
	};
	const instruction = { extract: true } as const;

	it('is extracted, with what it produced, when it has a record', () => {
		expect(
			itemExtractionOf({
				policy: instruction,
				record: { version: 1, claims: [claim], nodes: [node] },
				extractedThrough: 20,
				recallSince: 0,
				n: 11
			})
		).toEqual({ state: 'extracted', version: 1, claims: [claim], nodes: [node] });
	});

	it('says why it is not extracted', () => {
		expect(
			itemExtractionOf({
				policy: { extract: false, reason: 'self' },
				record: null,
				extractedThrough: 20,
				recallSince: 0,
				n: 11
			})
		).toEqual({ state: 'not_extracted', reason: 'self' });
		expect(
			itemExtractionOf({
				policy: { extract: false, reason: 'content' },
				record: null,
				extractedThrough: 2,
				recallSince: 0,
				n: 11
			})
		).toEqual({ state: 'not_extracted', reason: 'content' });
	});

	it('is pending, with how far extraction has got, past the watermark', () => {
		expect(
			itemExtractionOf({
				policy: instruction,
				record: null,
				extractedThrough: 10,
				recallSince: 4,
				n: 11
			})
		).toEqual({ state: 'pending', extractedThrough: 10 });
	});

	it('is extracted with nothing found at or before the watermark', () => {
		expect(
			itemExtractionOf({
				policy: instruction,
				record: null,
				extractedThrough: 11,
				recallSince: 4,
				n: 11
			})
		).toEqual({ state: 'extracted', version: 0, claims: [], nodes: [] });
	});

	it('is the backlog when it arrived before the home had recall, and has no record', () => {
		const before = { policy: instruction, extractedThrough: 11, recallSince: 4, n: 4 };
		expect(itemExtractionOf({ ...before, record: null })).toEqual({
			state: 'not_extracted',
			reason: 'backlog'
		});
		// The policy's reason comes first, and a record (R2's backlog filled) wins over both.
		expect(
			itemExtractionOf({ ...before, policy: { extract: false, reason: 'self' }, record: null })
		).toEqual({ state: 'not_extracted', reason: 'self' });
		expect(
			itemExtractionOf({ ...before, record: { version: 1, claims: [claim], nodes: [node] } })
		).toEqual({ state: 'extracted', version: 1, claims: [claim], nodes: [node] });
	});

	it('is pending in the backlog once history is on, and extracted once written back past it', () => {
		const before = { policy: instruction, record: null, extractedThrough: 11, recallSince: 4 };
		expect(itemExtractionOf({ ...before, n: 2, history: { on: true, through: 5 } })).toEqual({
			state: 'pending',
			extractedThrough: 11
		});
		expect(itemExtractionOf({ ...before, n: 3, history: { on: true, through: 3 } })).toEqual({
			state: 'extracted',
			version: 0,
			claims: [],
			nodes: []
		});
		// Turned off again: what is left is the backlog; what was written back stays extracted.
		expect(itemExtractionOf({ ...before, n: 2, history: { on: false, through: 3 } })).toEqual({
			state: 'not_extracted',
			reason: 'backlog'
		});
		expect(itemExtractionOf({ ...before, n: 4, history: { on: false, through: 3 } }).state).toBe(
			'extracted'
		);
	});
});

describe('the extraction watermark', () => {
	it('moves to the end of a batch that follows on', () => {
		expect(advanceWatermark(10, { from: 11, to: 30 })).toBe(30);
		expect(advanceWatermark(10, { from: 5, to: 30 })).toBe(30);
	});

	it('stays put when a batch leaves a gap, so the lag stays visible', () => {
		expect(advanceWatermark(10, { from: 31, to: 50 })).toBe(10);
	});

	it('never moves back for a batch delivered twice', () => {
		expect(advanceWatermark(30, { from: 11, to: 20 })).toBe(30);
	});
});
