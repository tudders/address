import type { ItemDraft } from '../../domain/item';
import {
	recallRules,
	validateExtraction,
	type CitedRead,
	type ExtractionAnswer,
	type ExtractionBatch,
	type ExtractionWrite,
	type ReadPointerView
} from '../../domain/recall';
import type {
	FixtureForum,
	LoadedRecallFixture,
	RecallFixtureOptions
} from '../../ports/agent-homes';
import type { ExtractPointer, RecordedExtraction } from '../../ports/extract-homes';
import type { ReadRecord } from '../../ports/turn-homes';

// For tests only: the recall spike's synthetic home (`src/lib/spikes/recall/recall-spike.worker.js`,
// copied here, never imported: the spike is not production code), at 1,000 items, as drafts the
// real `AgentStore` stores and the answers an extractor would give for them.
//
// The owner took three courses in 2026 term 2: COMP2041 Software Construction, COMP2521 Data
// Structures and Algorithms, and COMP3311 Database Systems, which they dropped on 20 June. Planted
// around them (behavioural.md, "Headline 1"): COMP2041's Assignment 2, extended from 10 to 14 July,
// submitted 3 days late, penalised 15%, and challenged by the agent (an action's item); COMP2521's
// Assignment 2, 3 days late in July and penalised but never challenged; COMP2521's Assignment 3,
// challenged but 2 days late; COMP2041's Assignment 1, 3 days late and challenged, in June; and a
// July 2025 case. The rest is two other years of terms, and mail from friends (content, never
// extracted) and "Thanks!" (an instruction that names nothing).
//
// R1 extracts only instructions and actions' items, so the learning system's mail arrives as an
// instruction here, as it would from an `instruction` hook the owner pointed at it.

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MINUTE = 60_000;
const START = Date.UTC(2024, 0, 1);
const END = Date.UTC(2026, 10, 30);

export const fixtureAgentId = 'agent-recall-0001';
export const fixtureOwner = 'user:owner';
const AGENT = `agent:${fixtureAgentId}`;
const LMS = 'person:lms@uni.example';
const OWNER_MAIL = 'person:owner@uni.example';

/** Deterministic: every value is a pure function of (index, salt). */
function hash(a: number, b: number): number {
	let h = (Math.imul(a, 0x9e3779b1) ^ Math.imul(b + 0x7f4a7c15, 0x85ebca6b)) >>> 0;
	h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
	h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
	return (h ^ (h >>> 16)) >>> 0;
}
const rnd = (i: number, salt: number) => hash(i, salt) / 4294967296;

const MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December'
];
const dateText = (ms: number) => {
	const d = new Date(ms);
	return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

const COURSE_NAMES = [
	'Software Construction',
	'Data Structures and Algorithms',
	'Database Systems',
	'Programming Fundamentals',
	'Operating Systems',
	'Computer Networks',
	'Algorithm Design',
	'Discrete Mathematics',
	'Computer Graphics',
	'Machine Learning',
	'Artificial Intelligence',
	'Compilers',
	'Security Engineering',
	'Human Computer Interaction',
	'Distributed Systems',
	'Web Applications',
	'Mobile Development',
	'Software Testing',
	'Information Retrieval',
	'Computer Vision',
	'Robotics',
	'Embedded Systems',
	'Theory of Computation',
	'Cryptography',
	'Data Mining',
	'Natural Language Processing',
	'Cloud Computing',
	'Game Design',
	'Requirements Engineering',
	'Project Management',
	'Linear Algebra',
	'Statistics',
	'Calculus',
	'Physics',
	'Ethics in Computing',
	'Entrepreneurship',
	'Technical Writing',
	'Parallel Computing',
	'Quantum Computing',
	'Data Structures (legacy)'
];
const FIXED_CODES: Record<number, number> = { 0: 2041, 1: 2521, 2: 3311, 3: 1511, 39: 1927 };
export const fixtureCourses = COURSE_NAMES.map((name, c) => {
	const code = `COMP${FIXED_CODES[c] ?? 3000 + c * 13}`;
	return { c, code, name, key: `course:${code.toLowerCase()}` };
});

const TERMS: { y: number; t: number; start: number; end: number }[] = [];
for (const y of [2024, 2025, 2026]) {
	TERMS.push(
		{ y, t: 1, start: Date.UTC(y, 1, 12), end: Date.UTC(y, 4, 10) },
		{ y, t: 2, start: Date.UTC(y, 5, 3), end: Date.UTC(y, 7, 30) },
		{ y, t: 3, start: Date.UTC(y, 8, 16), end: Date.UTC(y, 11, 6) }
	);
}
/** The owner's three courses in term k. 2026 term 2 (k = 7) is the one the questions are about. */
const enrolledIn = (k: number) =>
	k === 7 ? [0, 1, 2] : [3 + ((k * 3) % 36), 3 + ((k * 3 + 1) % 36), 3 + ((k * 3 + 2) % 36)];

const SPECIAL: Record<
	string,
	{ dueOrig?: number; due?: number; late?: number; challenge?: string }
> = {
	'7:0:2': {
		dueOrig: Date.UTC(2026, 6, 10, 13, 59),
		due: Date.UTC(2026, 6, 14, 13, 59),
		late: 3,
		challenge: 'agent'
	},
	'7:0:1': { late: 3, challenge: 'owner' },
	'7:1:2': { late: 3 },
	'7:1:3': { late: 2, challenge: 'owner' },
	'4:16:2': { late: 3, challenge: 'owner' }
};
const ASK_AT = Date.UTC(2026, 6, 24, 9);

/** The action whose reply is the agent's challenge: its item carries this in `meta`. */
export const fixtureChallengeAction = 'action-challenge-0001';

/** A node as the extractor declares it, and a claim as it answers it (dates in ms here). */
interface PlanNode {
	readonly key: string;
	readonly label: string;
	readonly aliases?: readonly string[];
}
interface PlanClaim {
	readonly s: string;
	readonly p: string;
	readonly o?: string;
	readonly v?: string;
	readonly from: number;
	readonly to?: number | null;
	readonly supersedes?: { readonly s: string; readonly p: string; readonly o?: string };
	/** The text the claim cites; must occur in the body. */
	readonly span: string;
}

export interface FixtureItem {
	readonly at: number;
	readonly tag: string;
	readonly draft: ItemDraft;
	/** What an extractor answers for it; null for an item that names nothing. */
	readonly answer: {
		readonly nodes: readonly PlanNode[];
		readonly claims: readonly PlanClaim[];
	} | null;
}

function draft(input: {
	tag: string;
	author: string;
	locale: string;
	subject: string | null;
	body: string;
	trust: ItemDraft['trust'];
	meta?: Record<string, unknown>;
}): ItemDraft {
	return {
		channel: 'email',
		locale: input.locale,
		author: input.author,
		trust: input.trust,
		subject: input.subject,
		body: input.body,
		contentHash: `sha256:${input.tag}`,
		externalId: `<${input.tag}@fixture.example>`,
		attachments: [],
		meta: input.meta ?? null,
		edges: []
	};
}

const courseNode = (c: number): PlanNode => {
	const course = fixtureCourses[c];
	const short = course.name.replace(/ and Algorithms$/, '').replace(/ \(legacy\)$/, '');
	return { key: course.key, label: `${course.code} ${course.name}`, aliases: [course.code, short] };
};

function slug(code: string, term: { y: number; t: number }, j: number) {
	return `${code.toLowerCase()}-${term.y}t${term.t}-${j}`;
}

/** Recall R2: the COMP2041 forums, and who made the challenge. */
export interface FixtureShape {
	/** Place ids of the course's forums. Absent: fixed ids, for tests with no places. */
	readonly forums?: Readonly<Record<FixtureForum, string>>;
	/** The agent, as an action's item (default), or the owner's own mail. */
	readonly challengeBy?: 'agent' | 'owner';
}

/** Fixed forum ids for a fixture with no places of its own. */
export const fixtureForumIds: Readonly<Record<FixtureForum, string>> = {
	general: '00000000-0000-4000-8000-00000000f001',
	assignments: '00000000-0000-4000-8000-00000000f002',
	help: '00000000-0000-4000-8000-00000000f003',
	admin: '00000000-0000-4000-8000-00000000f004'
};

/** A forum's label, as the fixture's notices name it. */
export const fixtureForumLabel = (forum: FixtureForum) => `comp2041-${forum}`;

/** The topics the challenge is about: what a read of the `outage` thread names. */
export const fixtureTopics = {
	outage: { key: 'topic:submission-outage', label: 'submission outage' },
	penalty: { key: 'topic:late-penalty', label: 'late penalty' }
} as const;

const topicNode = (topic: (typeof fixtureTopics)[keyof typeof fixtureTopics]): PlanNode => ({
	key: topic.key,
	label: topic.label,
	aliases: [topic.label]
});

/** Everything planted: items with the claims an extractor would produce, oldest first. */
function planted(shape: FixtureShape = {}): FixtureItem[] {
	const forums = shape.forums ?? fixtureForumIds;
	const challengeBy = shape.challengeBy ?? 'agent';
	const items: FixtureItem[] = [];
	const lms = (
		tag: string,
		at: number,
		subject: string,
		body: string,
		answer: FixtureItem['answer']
	) =>
		items.push({
			at,
			tag,
			draft: draft({ tag, author: LMS, locale: 'email:lms', subject, body, trust: 'instruction' }),
			answer
		});
	TERMS.forEach((term, k) => {
		if (term.start - 7 * DAY > END) return;
		for (const c of enrolledIn(k)) {
			const course = fixtureCourses[c];
			const enrolment = `enrolled in ${course.code} ${course.name}`;
			lms(
				`enrol-${k}-${c}`,
				term.start - 7 * DAY + 2 * HOUR,
				`${course.code} enrolment`,
				`You are ${enrolment} for ${term.y} term ${term.t}, from ${dateText(term.start)} to ${dateText(term.end)}.`,
				{
					nodes: [courseNode(c)],
					claims: [
						{
							s: fixtureOwner,
							p: 'enrolled-in',
							o: course.key,
							from: term.start,
							to: term.end,
							span: enrolment
						}
					]
				}
			);
			if (k === 7 && c === 0) {
				// The course's forums (recall R2): the agent reads them, the questions name them.
				const names = (['general', 'assignments', 'help'] as const).map(fixtureForumLabel);
				const nodes = (['general', 'assignments', 'help'] as const).map((forum): PlanNode => ({
					key: `place:${forums[forum]}`,
					label: fixtureForumLabel(forum),
					aliases: [fixtureForumLabel(forum)]
				}));
				lms(
					'forums',
					term.start - 7 * DAY + 3 * HOUR,
					`${course.code} forums`,
					`${course.code} has three forums: ${names.join(', ')}.`,
					{
						nodes: [courseNode(c), ...nodes],
						claims: nodes.map((node) => ({
							s: course.key,
							p: 'has-forum',
							o: node.key,
							from: term.start - 7 * DAY,
							span: node.label
						}))
					}
				);
			}
			const drop = k === 7 && c === 2 ? Date.UTC(2026, 5, 20, 9) : null;
			if (drop) {
				lms(
					'drop',
					drop,
					`${course.code} withdrawal`,
					`You have withdrawn from ${course.code} ${course.name}.`,
					{
						nodes: [courseNode(c)],
						claims: [
							{
								s: fixtureOwner,
								p: 'enrolled-in',
								o: course.key,
								from: term.start,
								to: drop,
								supersedes: { s: fixtureOwner, p: 'enrolled-in', o: course.key },
								span: `withdrawn from ${course.code}`
							}
						]
					}
				);
			}
			for (let j = 1; j <= 4; j++) {
				const spec = SPECIAL[`${k}:${c}:${j}`] ?? {};
				const due = spec.due ?? term.start + (21 * j - 7) * DAY + 13 * HOUR + 59 * MINUTE;
				const first = spec.dueOrig ?? due;
				const id = slug(course.code, term, j);
				const assessment: PlanNode = {
					key: `assessment:${id}`,
					label: `${course.code} ${term.y} T${term.t} Assignment ${j}`
				};
				const noticeAt = first - 14 * DAY;
				if ((drop && noticeAt > drop) || noticeAt > END) continue;
				lms(
					`notice-${k}-${c}-${j}`,
					noticeAt,
					`${course.code} Assignment ${j}`,
					`${course.code} ${course.name}: Assignment ${j} is due ${dateText(first)}.`,
					{
						nodes: [courseNode(c), assessment],
						claims: [
							{
								s: course.key,
								p: 'has-assessment',
								o: assessment.key,
								from: first,
								to: first,
								span: `Assignment ${j} is due ${dateText(first)}`
							}
						]
					}
				);
				if (spec.dueOrig) {
					lms(
						`extend-${k}-${c}-${j}`,
						spec.dueOrig - 3 * DAY,
						`${course.code} Assignment ${j} extension`,
						`${course.code} Assignment ${j}: the due date is extended to ${dateText(due)}.`,
						{
							nodes: [courseNode(c), assessment],
							claims: [
								{
									s: course.key,
									p: 'has-assessment',
									o: assessment.key,
									from: due,
									to: due,
									supersedes: { s: course.key, p: 'has-assessment', o: assessment.key },
									span: `extended to ${dateText(due)}`
								}
							]
						}
					);
				}
				if (drop) continue;
				const salt = k * 1000 + c * 10 + j;
				const late = spec.late ?? (rnd(salt, 11) < 0.12 ? (rnd(salt, 12) < 0.5 ? 1 : 2) : 0);
				const submittedAt = late === 0 ? due - 5 * HOUR : due + (late - 1) * DAY + 15 * HOUR;
				if (submittedAt > END) continue;
				const submission: PlanNode = {
					key: `submission:${id}`,
					label: `${assessment.label} submission`
				};
				lms(
					`submit-${k}-${c}-${j}`,
					submittedAt,
					`${course.code} Assignment ${j} submitted`,
					`Submission received for ${course.code} Assignment ${j} on ${dateText(submittedAt)}.`,
					{
						nodes: [assessment, submission],
						claims: [
							{
								s: assessment.key,
								p: 'submitted',
								o: submission.key,
								from: submittedAt,
								span: `Submission received for ${course.code} Assignment ${j}`
							}
						]
					}
				);
				if (late === 0) continue;
				const penalty: PlanNode = {
					key: `penalty:${id}`,
					label: `${assessment.label} late penalty`
				};
				const penaltyAt = submittedAt + 2 * DAY;
				lms(
					`penalty-${k}-${c}-${j}`,
					penaltyAt,
					`${course.code} Assignment ${j} late penalty`,
					`Late penalty of ${5 * late}% applied to ${course.code} Assignment ${j}.`,
					{
						nodes: [submission, penalty],
						claims: [
							{
								s: submission.key,
								p: 'penalised',
								o: penalty.key,
								from: penaltyAt,
								span: `Late penalty of ${5 * late}% applied`
							},
							{
								s: penalty.key,
								p: 'amount',
								v: `${5 * late}%`,
								from: penaltyAt,
								span: `${5 * late}%`
							}
						]
					}
				);
				const challenge: PlanNode = {
					key: `challenge:${id}`,
					label: `Challenge to ${penalty.label}`
				};
				const challengedBy =
					spec.challenge === 'agent' && challengeBy === 'owner' ? 'owner-outage' : spec.challenge;
				if (challengedBy === 'owner-outage') {
					// The owner wrote the challenge themselves: no action, so no `cites` (tier 2).
					items.push({
						at: ASK_AT,
						tag: 'challenge',
						draft: draft({
							tag: 'challenge',
							author: OWNER_MAIL,
							locale: 'email:admin',
							subject: `${course.code} Assignment ${j} late penalty`,
							body: `I am challenging the late penalty for ${course.code} Assignment ${j}: the submission system was down on 13 and 14 July, as people said on the course forum.`,
							trust: 'instruction'
						}),
						answer: {
							nodes: [
								penalty,
								challenge,
								topicNode(fixtureTopics.outage),
								topicNode(fixtureTopics.penalty)
							],
							claims: [
								{
									s: challenge.key,
									p: 'challenges',
									o: penalty.key,
									from: ASK_AT,
									span: `challenging the late penalty for ${course.code} Assignment ${j}`
								}
							]
						}
					});
				} else if (challengedBy === 'agent') {
					items.push({
						at: ASK_AT,
						tag: 'ask',
						draft: draft({
							tag: 'ask',
							author: OWNER_MAIL,
							locale: 'email:ask',
							subject: 'Late penalty',
							body: `Please challenge the late penalty on ${course.name} Assignment ${j}. The submission system was down, someone said so on the forum.`,
							trust: 'instruction'
						}),
						answer: {
							nodes: [
								courseNode(c),
								assessment,
								topicNode(fixtureTopics.outage),
								topicNode(fixtureTopics.penalty)
							],
							claims: []
						}
					});
					const body = `Request to waive the late penalty for ${course.code} Assignment ${j}: the submission system was down on 13 and 14 July, as reported on the course forum.`;
					items.push({
						at: ASK_AT + 5 * MINUTE,
						tag: 'challenge',
						draft: draft({
							tag: 'challenge',
							author: AGENT,
							locale: 'email:admin',
							subject: `${course.code} Assignment ${j} late penalty`,
							body,
							trust: 'self',
							meta: { actionId: fixtureChallengeAction }
						}),
						answer: {
							nodes: [penalty, challenge],
							claims: [
								{
									s: challenge.key,
									p: 'challenges',
									o: penalty.key,
									from: ASK_AT + 5 * MINUTE,
									span: `Request to waive the late penalty for ${course.code} Assignment ${j}`
								}
							]
						}
					});
				} else if (challengedBy === 'owner') {
					const tag = `appeal-${k}-${c}-${j}`;
					items.push({
						at: penaltyAt + 3 * DAY,
						tag,
						draft: draft({
							tag,
							author: OWNER_MAIL,
							locale: `email:staff${c}`,
							subject: `${course.code} Assignment ${j}`,
							body: `I am appealing the late penalty for ${course.code} Assignment ${j}. I had a medical certificate, please reconsider.`,
							trust: 'instruction'
						}),
						answer: {
							nodes: [penalty, challenge],
							claims: [
								{
									s: challenge.key,
									p: 'challenges',
									o: penalty.key,
									from: penaltyAt + 3 * DAY,
									span: `appealing the late penalty for ${course.code} Assignment ${j}`
								}
							]
						}
					});
				}
			}
		}
	});
	return items;
}

const WORDS = ['allotment', 'library', 'coffee', 'tram', 'concert', 'rain', 'bicycle', 'pizza'];

/**
 * The fixture's items, oldest first: everything planted, then noise to `total`, spread evenly over
 * the three years. One in six noise items is "Thanks!" from the owner (an instruction that names
 * nothing); the rest is mail from friends (content).
 */
export function recallFixture(total = 1000, shape: FixtureShape = {}): FixtureItem[] {
	const items = planted(shape);
	const noise = Math.max(0, total - items.length);
	for (let i = 0; i < noise; i++) {
		const at = START + Math.floor(((i + 0.5) * (END - START)) / noise) + 17 * MINUTE;
		const tag = `noise-${i}`;
		if (i % 6 === 0) {
			items.push({
				at,
				tag,
				draft: draft({
					tag,
					author: OWNER_MAIL,
					locale: `email:thanks-${i}`,
					subject: 'Re: note',
					body: 'Thanks!',
					trust: 'instruction'
				}),
				answer: null
			});
		} else {
			const friend = i % 40;
			items.push({
				at,
				tag,
				draft: draft({
					tag,
					author: `person:friend${friend}@mail.example`,
					locale: `email:friend-${friend}`,
					subject: `About the ${WORDS[i % WORDS.length]}`,
					body: `Are you coming to the ${WORDS[i % WORDS.length]} thing on ${dateText(at)}? It was ${WORDS[(i * 3) % WORDS.length]} again.`,
					trust: 'content'
				}),
				answer: null
			});
		}
	}
	return items.sort((a, b) => a.at - b.at || a.tag.localeCompare(b.tag));
}

/**
 * What a perfect extractor answers for a batch: each planted item's nodes and claims, with every
 * span found in the item's own body. `byId` maps a stored item's id to its fixture item.
 */
export function fixtureAnswer(
	batch: ExtractionBatch,
	byId: ReadonlyMap<string, FixtureItem>
): ExtractionAnswer {
	const iso = (ms: number) => new Date(ms).toISOString();
	// The fixture files the owner's facts under `user:owner`; a real home's owner is `user:<id>`, the
	// key a turn names as the person asking. Store tests' owner is `user:owner`, so there it is the same.
	const owner = batch.hubs.find((key) => key.startsWith('user:')) ?? fixtureOwner;
	const keyOf = (key: string) => (key === fixtureOwner ? owner : key);
	return {
		items: batch.items.flatMap((item) => {
			const planned = byId.get(item.id)?.answer;
			if (!planned) return [];
			return [
				{
					n: item.n,
					nodes: planned.nodes.map((node) => ({
						key: keyOf(node.key),
						label: node.label,
						aliases: [...(node.aliases ?? [])]
					})),
					claims: planned.claims.map((claim) => {
						const start = item.body.indexOf(claim.span);
						if (start < 0) throw new Error(`"${claim.span}" is not in "${item.body}"`);
						return {
							s: keyOf(claim.s),
							p: claim.p,
							...(claim.o ? { o: keyOf(claim.o) } : {}),
							...(claim.v ? { v: claim.v } : {}),
							from: iso(claim.from),
							...(claim.to !== undefined ? { to: claim.to === null ? null : iso(claim.to) } : {}),
							...(claim.supersedes
								? {
										supersedes: {
											...claim.supersedes,
											s: keyOf(claim.supersedes.s),
											...(claim.supersedes.o ? { o: keyOf(claim.supersedes.o) } : {})
										}
									}
								: {}),
							span: [start, start + claim.span.length] as const,
							conf: 90
						};
					})
				}
			];
		})
	};
}

// --- the test-only loader (recall R2, seam 4) ------------------------------------------------------

/** What the loader needs of a home: the real write paths, and the few marks only a test may set. */
export interface FixtureHome {
	readonly agentId: string;
	readonly version: number;
	/** Stores one item as it arrives (no turn starts: a test's mail has no address). */
	arrive(draft: ItemDraft, at: Date): Promise<{ id: string; n: number; receiptId: string }>;
	extractionBatch(pointer: ExtractPointer): ExtractionBatch | null;
	recordExtraction(write: ExtractionWrite): RecordedExtraction | null;
	recordRead(read: ReadRecord): { pointer: ReadPointerView } | null;
	/** The newest item `n`. */
	newest(): number;
	/** Sets the hand-on mark, the watermark (keeping its claim id), and, with a value, `recall_since`. */
	mark(marks: { through: number; extractedThrough?: number; recallSince?: number }): void;
	/** Sets the backlog's counted items (history loaded already counted). */
	countedHistory(items: number): void;
	/** Writes the challenge's action, completed, citing the reads. */
	challengeAction(action: {
		id: string;
		messageId: string;
		causeReceiptId: string;
		initiator: string;
		destination: string;
		body: string;
		at: number;
		cites: readonly CitedRead[];
	}): Promise<void>;
}

/** The forum the challenge's read is in, and its thread, when a test gives no reads. */
const defaultOutageRead = {
	forum: 'assignments' as const,
	thread: 'outage',
	version: 12,
	topics: [fixtureTopics.outage.key, fixtureTopics.penalty.key],
	at: new Date(Date.UTC(2026, 6, 22, 10)).toISOString()
};

/**
 * Loads the fixture into a home through its real write paths (`loadRecallFixture`, test only):
 * `history` owner notes first, then marked as the backlog (at or before `recall_since`, counted);
 * the 1,000 items, each arriving as it would; their extraction, batch by batch, written back with
 * `recordExtraction` as the consumer does, leaving the newest `unextracted` past
 * `extracted_through`; the hand-on mark at the newest item, so the alarm hands none of it on; the
 * reads as read pointers; and, when the agent made the challenge, its action citing those reads.
 */
export async function loadFixture(
	home: FixtureHome,
	options: RecallFixtureOptions
): Promise<LoadedRecallFixture> {
	const forums = options.forums ?? fixtureForumIds;
	const challengeBy = options.challengeBy ?? 'agent';
	const history = Math.max(0, Math.min(options.history ?? 0, 1000));
	for (let i = 0; i < history; i++) {
		const tag = `history-${i}`;
		await home.arrive(
			draft({
				tag,
				author: OWNER_MAIL,
				locale: `email:history-${i}`,
				subject: `Note ${i + 1}`,
				body: `Note ${i + 1}: the COMP1511 lab is moved to room ${100 + i}.`,
				trust: 'instruction'
			}),
			new Date(Date.UTC(2023, 5, 1) + i * HOUR)
		);
	}
	const before = home.newest();
	home.mark({
		through: before,
		extractedThrough: before,
		...(history > 0 ? { recallSince: before } : {})
	});
	if (history > 0) home.countedHistory(history);

	const items = recallFixture(1000, { forums, challengeBy });
	const byId = new Map<string, FixtureItem>();
	const stored: { id: string; n: number; receiptId: string; tag: string }[] = [];
	for (const item of items) {
		const arrived = await home.arrive(item.draft, new Date(item.at));
		byId.set(arrived.id, item);
		stored.push({ ...arrived, tag: item.tag });
	}
	const newest = home.newest();
	const last = newest - Math.max(0, Math.min(options.unextracted ?? 0, items.length));
	let claims = 0;
	for (let from = before + 1; from <= last; from += recallRules.batch) {
		const to = Math.min(last, from + recallRules.batch - 1);
		const batch = home.extractionBatch({ agentId: home.agentId, from, to, version: home.version });
		if (!batch) throw new Error('The fixture home has no owner.');
		const validated = validateExtraction(batch, fixtureAnswer(batch, byId));
		if (!validated.ok) throw new Error('The fixture answer is not readable.');
		claims += home.recordExtraction(validated.write)?.claims ?? 0;
	}
	home.mark({ through: newest });

	const ask = stored.find((item) => item.tag === 'ask');
	const turn = ask?.id ?? 'fixture';
	const reads = options.reads ?? (challengeBy === 'agent' ? [defaultOutageRead] : []);
	const cites: CitedRead[] = [];
	for (const read of reads) {
		const recorded = home.recordRead({
			turn,
			place: `place:${forums[read.forum]}`,
			label: fixtureForumLabel(read.forum),
			thread: read.thread,
			fromVersion: 1,
			version: read.version,
			hash: `fixture-${read.forum}-${read.thread}-${read.version}`,
			topics: read.topics,
			at: new Date(read.at)
		});
		if (recorded) {
			const { id, address, version, readAt } = recorded.pointer;
			cites.unshift({ id, address, version, readAt });
		}
	}
	const challenge = stored.find((item) => item.tag === 'challenge');
	if (challengeBy === 'agent' && ask && challenge) {
		await home.challengeAction({
			id: fixtureChallengeAction,
			messageId: ask.id,
			causeReceiptId: ask.receiptId,
			initiator: OWNER_MAIL,
			destination: `place:${forums.admin}`,
			body: byId.get(challenge.id)!.draft.body,
			at: byId.get(challenge.id)!.at,
			cites: cites.slice(0, 8)
		});
	}
	return { items: history + items.length, claims, extractedThrough: last };
}
