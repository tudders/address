// Recall spike (agents, recall stage): a synthetic agent home and a shared forum index, each in a
// SQLite-backed Durable Object, run by `recall.test.ts` in Miniflare (workerd). Not production code:
// nothing imports this file, and it imports nothing. See features/agents/recall/docs/plan.md.
//
// The home holds today's item store (item, FTS5) plus the proposed recall tables: entity, alias,
// claim (with validity and supersession), mention (typed, signed source), read_ptr (read pointers),
// extraction (one row per extracted item), and day_n (the first arrival of each day). The world
// object holds forum posts with a b-tree by (place, posted_at) and an FTS5 index with the place as a
// column, standing in for ADR 0009's shared search index.
//
// Every query is measured with the cursor's rowsRead and rowsWritten (what Durable Objects bill),
// its EXPLAIN QUERY PLAN, and wall time inside the object.

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MINUTE = 60_000;
const START = Date.UTC(2024, 0, 1);
const END = Date.UTC(2026, 10, 30);
const SPAN = END - START;

/** Degree cap for untyped expansion: more neighbours than this and the node is treated as a hub. */
const DEGREE_CAP = 1000;
/** Naive search pages before giving up (one page is one tool call returning 20 previews). */
const PAGE_CAP = 2000;

// ---------------------------------------------------------------------------------------------
// Deterministic randomness: every value is a pure function of (index, salt), so chunks can be
// seeded in any request and both objects agree on the world.

function hash(a, b) {
	let x =
		Math.imul((a >>> 0) ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul((b + 0x632be5ab) >>> 0, 0xc2b2ae35);
	x ^= Math.floor(a / 4294967296);
	x ^= x >>> 16;
	x = Math.imul(x, 0x7feb352d);
	x ^= x >>> 15;
	x = Math.imul(x, 0x846ca68b);
	x ^= x >>> 16;
	return x >>> 0;
}
const rnd = (i, salt) => hash(i, salt) / 4294967296;
/** Skewed towards low indexes, so a few values are hubs. */
const skew = (n, i, salt) => Math.floor(rnd(i, salt) ** 2 * n);

// ---------------------------------------------------------------------------------------------
// The world the owner lives in: courses, forums, topics, terms.

const OWNER = 'person:owner';
const AGENT = 'agent:me';
const LMS = 'person:lms@uni.example';
const DIGEST = 'person:digest@uni.example';
const ADMIN = 'person:admin@uni.example';
const ALWAYS_HUBS = new Set([OWNER, AGENT]);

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
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dateText = (ms) => {
	const d = new Date(ms);
	return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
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
const FIXED_CODES = { 0: 2041, 1: 2521, 2: 3311, 3: 1511, 39: 1927 };
const COURSES = COURSE_NAMES.map((name, c) => {
	const code = `COMP${FIXED_CODES[c] ?? 3000 + c * 13}`;
	return { c, code, name, key: `course:${code.toLowerCase()}` };
});

const FORUM_KINDS = [
	['g', 'general'],
	['a', 'assignments'],
	['h', 'help']
];
const CLUBS = ['chess', 'robotics', 'hiking', 'film', 'debating', 'music'];
const FORUMS = [];
for (const course of COURSES) {
	for (const [k, label] of FORUM_KINDS) {
		FORUMS.push({
			id: `f${course.c}${k}`,
			key: `place:f${course.c}${k}`,
			label: `${course.code} ${label} forum`,
			course: course.c
		});
	}
}
for (let j = 0; j < 30; j++) {
	FORUMS.push({
		id: `fc${j}`,
		key: `place:fc${j}`,
		label: `${CLUBS[j % CLUBS.length]} club ${j} forum`,
		course: -1
	});
}
const forumById = new Map(FORUMS.map((forum) => [forum.id, forum]));

const SPECIAL_TOPICS = [
	'submission outage',
	'late penalty',
	'special consideration',
	'exam timetable',
	'group project',
	'marking rubric',
	'lab exercises',
	'tutorial allocation',
	'quiz results',
	'study group'
];
const SYLLABLES = ['ka', 'lo', 'mi', 'ra', 'ten', 'vo', 'shi', 'pu', 'dre', 'gal', 'nor', 'bex'];
const TOPICS = Array.from({ length: 200 }, (_, i) =>
	i < SPECIAL_TOPICS.length
		? SPECIAL_TOPICS[i]
		: `${SYLLABLES[i % 12]}${SYLLABLES[Math.floor(i / 12) % 12]}${SYLLABLES[(i * 7) % 12]}`
);
const topicKey = (i) => `topic:${i}`;

const TERMS = [];
for (const y of [2024, 2025, 2026]) {
	TERMS.push(
		{ y, t: 1, start: Date.UTC(y, 1, 12), end: Date.UTC(y, 4, 10) },
		{ y, t: 2, start: Date.UTC(y, 5, 3), end: Date.UTC(y, 7, 30) },
		{ y, t: 3, start: Date.UTC(y, 8, 16), end: Date.UTC(y, 11, 6) }
	);
}
/** The owner's three courses in term k. 2026 term 2 (k = 7) is the one the questions are about. */
const enrolledIn = (k) =>
	k === 7 ? [0, 1, 2] : [3 + ((k * 3) % 36), 3 + ((k * 3 + 1) % 36), 3 + ((k * 3 + 2) % 36)];
const termAt = (t) => {
	let found = 0;
	for (let k = 0; k < TERMS.length; k++) if (TERMS[k].start - 14 * DAY <= t) found = k;
	return found;
};

// The planted cases. Key: term:course:assessment.
const SPECIAL = {
	// The answer: Software Construction, assignment 2, extended from 10 to 14 July, submitted 3 days
	// late, penalised, and challenged by the agent citing a forum thread it read.
	'7:0:2': {
		dueOrig: Date.UTC(2026, 6, 10, 13, 59),
		due: Date.UTC(2026, 6, 14, 13, 59),
		late: 3,
		challenge: 'agent'
	},
	// Distractors.
	'7:0:1': { late: 3, challenge: 'owner' }, // June, not July
	'7:1:2': { late: 3 }, // July, 3 days late, never challenged
	'7:1:3': { late: 2, challenge: 'owner' }, // July, challenged, but 2 days late
	'4:16:2': { late: 3, challenge: 'owner' } // July 2025
};

const ANSWER_READ_AT = Date.UTC(2026, 6, 22, 10);
const ASK_AT = Date.UTC(2026, 6, 24, 9);
const readIdOf = (at, k) => at * 8 + k;

function slug(course, term, j) {
	return `${course.code.toLowerCase()}-${term.y}t${term.t}-${j}`;
}

/** Everything planted: items (with the claims an extractor would produce), reads, and posts. */
function buildPlan() {
	const items = [];
	const reads = [
		{ tag: 'answer', at: ANSWER_READ_AT, k: 1, forum: 'f0a', thread: 'outage', topics: [0, 1] },
		{
			tag: 'other-course',
			at: Date.UTC(2026, 6, 20, 12),
			k: 2,
			forum: 'f5a',
			thread: 'wifi',
			topics: [0]
		},
		{
			tag: 'same-course',
			at: Date.UTC(2026, 6, 23, 12),
			k: 3,
			forum: 'f0g',
			thread: 'rules',
			topics: [1]
		},
		{
			tag: 'last-year',
			at: Date.UTC(2025, 7, 10, 12),
			k: 4,
			forum: 'f0a',
			thread: 'old',
			topics: [0]
		}
	];
	const posts = [
		{
			at: Date.UTC(2026, 6, 21, 15),
			forum: 'f0a',
			thread: 'outage',
			body: 'The submission system was down on 13 and 14 July. The course admin says late penalties for Assignment 2 will be waived on request.'
		},
		{
			at: Date.UTC(2026, 6, 20, 11),
			forum: 'f5a',
			thread: 'wifi',
			body: 'Library wifi was down all morning and the submission page timed out. Is the late penalty waived?'
		},
		{
			at: Date.UTC(2026, 6, 23, 11),
			forum: 'f0g',
			thread: 'rules',
			body: 'How is the late penalty calculated for Assignment 2?'
		},
		{
			at: Date.UTC(2025, 7, 9, 9),
			forum: 'f0a',
			thread: 'old',
			body: 'The submission system was down last night, will the late penalty be waived?'
		}
	];
	const seen = new Set();
	TERMS.forEach((term, k) => {
		for (const c of enrolledIn(k)) {
			const course = COURSES[c];
			const claims = [
				{ s: OWNER, p: 'enrolled-in', o: course.key, from: term.start, to: term.end }
			];
			if (!seen.has(c)) {
				seen.add(c);
				for (const [kind] of FORUM_KINDS) {
					claims.push({
						s: course.key,
						p: 'has-forum',
						o: `place:f${c}${kind}`,
						from: START,
						to: null
					});
				}
			}
			items.push({
				at: term.start - 7 * DAY + 2 * HOUR,
				tag: `enrol:${k}:${c}`,
				channel: 'email',
				locale: 'email:lms',
				author: LMS,
				subject: `${course.code} enrolment`,
				body: `You are enrolled in ${course.code} ${course.name} for ${term.y} term ${term.t}.`,
				mentions: [course.key],
				claims
			});
			const drop = k === 7 && c === 2 ? Date.UTC(2026, 5, 20, 9) : null;
			if (drop) {
				items.push({
					at: drop,
					tag: 'drop',
					channel: 'email',
					locale: 'email:lms',
					author: LMS,
					subject: `${course.code} withdrawal`,
					body: `You have withdrawn from ${course.code} ${course.name}.`,
					mentions: [course.key],
					supersede: { s: OWNER, p: 'enrolled-in', o: course.key, from: term.start, to: drop }
				});
			}
			for (let j = 1; j <= 4; j++) {
				const spec = SPECIAL[`${k}:${c}:${j}`] ?? {};
				const due = spec.due ?? term.start + (21 * j - 7) * DAY + 13 * HOUR + 59 * MINUTE;
				const first = spec.dueOrig ?? due;
				const id = slug(course, term, j);
				const assessment = `assessment:${id}`;
				const noticeAt = first - 14 * DAY;
				if ((drop && noticeAt > drop) || noticeAt > END) continue;
				items.push({
					at: noticeAt,
					tag: `notice:${k}:${c}:${j}`,
					channel: 'email',
					locale: 'email:lms',
					author: LMS,
					subject: `${course.code} Assignment ${j}`,
					body: `${course.code} ${course.name}: Assignment ${j} is due ${dateText(first)}.`,
					mentions: [course.key, assessment],
					claims: [{ s: course.key, p: 'has-assessment', o: assessment, from: first, to: first }]
				});
				if (spec.dueOrig) {
					items.push({
						at: spec.dueOrig - 3 * DAY,
						tag: `extend:${k}:${c}:${j}`,
						channel: 'email',
						locale: 'email:lms',
						author: LMS,
						subject: `${course.code} Assignment ${j} extension`,
						body: `${course.code} Assignment ${j}: the due date is extended to ${dateText(due)}.`,
						mentions: [course.key, assessment],
						supersede: { s: course.key, p: 'has-assessment', o: assessment, from: due, to: due }
					});
				}
				if (drop) continue;
				const salt = k * 1000 + c * 10 + j;
				const late = spec.late ?? (rnd(salt, 11) < 0.12 ? (rnd(salt, 12) < 0.5 ? 1 : 2) : 0);
				const submittedAt = late === 0 ? due - 5 * HOUR : due + (late - 1) * DAY + 15 * HOUR;
				if (submittedAt > END) continue;
				const submission = `submission:${id}`;
				items.push({
					at: submittedAt,
					tag: `submit:${k}:${c}:${j}`,
					channel: 'email',
					locale: 'email:lms',
					author: LMS,
					subject: `${course.code} Assignment ${j} submitted`,
					body: `Submission received for ${course.code} Assignment ${j} on ${dateText(submittedAt)}.`,
					mentions: [course.key, assessment],
					claims: [{ s: assessment, p: 'submitted', o: submission, from: submittedAt, to: null }]
				});
				if (late === 0) continue;
				const penalty = `penalty:${id}`;
				const penaltyAt = submittedAt + 2 * DAY;
				items.push({
					at: penaltyAt,
					tag: `penalty:${k}:${c}:${j}`,
					channel: 'email',
					locale: 'email:lms',
					author: LMS,
					subject: `${course.code} Assignment ${j} late penalty`,
					body: `Late penalty of ${5 * late}% applied to ${course.code} Assignment ${j}.`,
					mentions: [course.key, assessment, topicKey(1)],
					claims: [
						{
							s: submission,
							p: 'penalised',
							o: penalty,
							v: `${5 * late}%`,
							from: penaltyAt,
							to: null
						}
					]
				});
				if (spec.challenge === 'agent') {
					items.push({
						at: ASK_AT,
						tag: 'ask',
						channel: 'chat',
						locale: 'chat:owner',
						author: OWNER,
						subject: null,
						body: `Please challenge the late penalty on ${course.name} Assignment ${j}. The submission system was down, someone said so on the forum.`,
						mentions: [course.key, assessment, topicKey(0), topicKey(1)]
					});
					items.push({
						at: ASK_AT + 5 * MINUTE,
						tag: 'challenge',
						channel: 'email',
						locale: 'email:admin',
						author: AGENT,
						causeTag: 'ask',
						cites: [readIdOf(ANSWER_READ_AT, 1)],
						subject: `${course.code} Assignment ${j} late penalty`,
						body: `Request to waive the late penalty for ${course.code} Assignment ${j}: the submission system was down on 13 and 14 July, as reported on the course forum.`,
						mentions: [course.key, assessment, topicKey(0), topicKey(1)],
						claims: [
							{
								s: `challenge:${id}`,
								p: 'challenges',
								o: penalty,
								from: ASK_AT + 5 * MINUTE,
								to: null
							}
						]
					});
				} else if (spec.challenge === 'owner') {
					items.push({
						at: penaltyAt + 3 * DAY,
						tag: `appeal:${k}:${c}:${j}`,
						channel: 'email',
						locale: `email:staff${c}`,
						author: OWNER,
						subject: `${course.code} Assignment ${j}`,
						body: `I am appealing the late penalty for ${course.code} Assignment ${j}. I had a medical certificate, please reconsider.`,
						mentions: [course.key, assessment, topicKey(2), topicKey(1)],
						claims: [
							{
								s: `challenge:${id}`,
								p: 'challenges',
								o: penalty,
								from: penaltyAt + 3 * DAY,
								to: null
							}
						]
					});
				}
			}
		}
	});
	items.sort((a, b) => a.at - b.at);
	return { items, reads, posts };
}

const PLAN = buildPlan();

/** Every entity the home knows, in a fixed order, with its aliases. */
function buildEntities() {
	const entities = new Map();
	const add = (key, label, aliases = []) => {
		if (!entities.has(key))
			entities.set(key, { key, kind: key.slice(0, key.indexOf(':')), label, aliases: new Set() });
		const entity = entities.get(key);
		for (const alias of [label, ...aliases]) if (alias) entity.aliases.add(alias.toLowerCase());
	};
	add(OWNER, 'Owner');
	add(AGENT, 'Agent');
	add(LMS, 'Learning management system', ['lms@uni.example']);
	add(DIGEST, 'Forum digest', ['digest@uni.example']);
	add(ADMIN, 'Course admin', ['admin@uni.example']);
	for (const course of COURSES) {
		const short = course.name.replace(/ and Algorithms$/, '').replace(/ \(legacy\)$/, '');
		add(course.key, course.name, [course.code, short]);
	}
	for (const forum of FORUMS) add(forum.key, forum.label);
	TOPICS.forEach((label, i) => add(topicKey(i), label));
	for (let c = 0; c < COURSES.length; c++)
		add(`person:staff${c}@uni.example`, `${COURSES[c].code} staff`);
	for (let x = 0; x < 200; x++) add(`person:friend${x}@mail.example`, `Friend ${x}`);
	for (const item of PLAN.items) {
		for (const claim of item.claims ?? []) {
			for (const key of [claim.s, claim.o])
				if (key && !entities.has(key)) add(key, key.slice(key.indexOf(':') + 1));
		}
		for (const key of item.mentions ?? [])
			if (!entities.has(key)) add(key, key.slice(key.indexOf(':') + 1));
	}
	return [...entities.values()];
}

const ENTITIES = buildEntities();
const ENTITY_ID = new Map(ENTITIES.map((entity, i) => [entity.key, i + 1]));
const idOf = (key) => {
	const id = ENTITY_ID.get(key);
	if (!id) throw new Error(`unknown entity ${key}`);
	return id;
};

// ---------------------------------------------------------------------------------------------
// Noise: the ordinary traffic of a busy home and a busy campus.

function noiseItem(i, at) {
	const u = rnd(i, 1);
	const k = termAt(at);
	const course =
		COURSES[rnd(i, 2) < 0.6 ? enrolledIn(k)[Math.floor(rnd(i, 3) * 3)] : skew(40, i, 4)];
	let topic = 10 + skew(190, i, 5);
	if (rnd(i, 6) < 0.05) topic = 1;
	if (rnd(i, 7) < 0.002) topic = 0;
	const month = MONTHS[Math.floor(rnd(i, 8) * 12)];
	const label = TOPICS[topic];
	if (u < 0.15) {
		return {
			channel: 'chat',
			locale: 'chat:owner',
			author: OWNER,
			subject: null,
			body: `Can you check the ${label} notes for ${course.code}? Remind me about ${month}.`,
			mentions: [course.key, topicKey(topic)],
			claims: [{ s: OWNER, p: 'asked-about', o: topicKey(topic), from: at, to: null }]
		};
	}
	if (u < 0.3) {
		const forum = FORUMS[course.c * 3 + Math.floor(rnd(i, 9) * 3)];
		return {
			channel: 'chat',
			locale: 'chat:owner',
			author: AGENT,
			subject: null,
			body: `Done. I read the ${forum.label} and summarised ${1 + Math.floor(rnd(i, 10) * 30)} posts about ${label}.`,
			mentions: [forum.key, topicKey(topic)],
			claims: []
		};
	}
	if (u < 0.55) {
		const enrolment = rnd(i, 11) < 0.2 ? ' Enrolment for next term closes soon.' : '';
		return {
			channel: 'email',
			locale: 'email:lms',
			author: LMS,
			subject: `${course.code} reminder`,
			body: `${course.code} ${course.name}: reminder that late submissions incur a late penalty of 5% per day. The ${month} schedule for ${label} is on the course forum.${enrolment}`,
			mentions: [course.key],
			claims:
				rnd(i, 12) < 0.3
					? [{ s: course.key, p: 'announced', o: topicKey(topic), from: at, to: null }]
					: []
		};
	}
	if (u < 0.7) {
		const staff = `person:staff${course.c}@uni.example`;
		const extra = rnd(i, 13) < 0.3 ? ' Questions about the late penalty go to the admin.' : '';
		return {
			channel: 'email',
			locale: `email:staff${course.c}`,
			author: staff,
			subject: `${course.code} week ${1 + Math.floor(rnd(i, 14) * 10)}`,
			body: `Hi all, ${course.code} update: the ${label} challenge is open on the course forum.${extra}`,
			mentions: [course.key, topicKey(topic), staff],
			claims: [{ s: course.key, p: 'announced', o: topicKey(topic), from: at, to: null }]
		};
	}
	if (u < 0.85) {
		const forum = FORUMS[course.c * 3 + Math.floor(rnd(i, 15) * 3)];
		const t2 = 10 + skew(190, i, 16);
		const t3 = 10 + skew(190, i, 17);
		return {
			channel: 'email',
			locale: 'email:digest',
			author: DIGEST,
			subject: `Digest: ${forum.label}`,
			body: `Forum digest for ${forum.label}: ${2 + Math.floor(rnd(i, 18) * 40)} new posts about ${label}, ${TOPICS[t2]} and ${TOPICS[t3]}.`,
			mentions: [forum.key, topicKey(topic), topicKey(t2), topicKey(t3)],
			claims: []
		};
	}
	const friend = `person:friend${Math.floor(rnd(i, 19) * 200)}@mail.example`;
	const club = FORUMS[COURSES.length * 3 + Math.floor(rnd(i, 20) * 30)];
	return {
		channel: 'email',
		locale: `email:${friend.slice(7)}`,
		author: friend,
		subject: 'Meetup',
		body: `Are you going to the ${club.label.replace(' forum', '')} meetup in ${month}? Bring your ${label} notes.`,
		mentions: [friend, club.key],
		claims: []
	};
}

function noiseRead(i, count) {
	const at = START + Math.floor(((i + 0.5) * SPAN) / count);
	const u = rnd(i, 21);
	let forum;
	if (u < 0.5) {
		const c = enrolledIn(termAt(at))[Math.floor(rnd(i, 22) * 3)];
		forum = FORUMS[c * 3 + Math.floor(rnd(i, 23) * 3)];
	} else if (u < 0.8) {
		forum = FORUMS[Math.floor(rnd(i, 24) * 4) * 3 + Math.floor(rnd(i, 25) * 3)];
	} else {
		forum = FORUMS[COURSES.length * 3 + Math.floor(rnd(i, 26) * 30)];
	}
	let t1 = 10 + skew(190, i, 27);
	if (rnd(i, 28) < 0.002) t1 = 0;
	const t2 = rnd(i, 29) < 0.1 ? 1 : 10 + skew(190, i, 30);
	return {
		at,
		k: 0,
		forum: forum.id,
		thread: `t${hash(i, 31) % 200}`,
		topics: t1 === t2 ? [t1] : [t1, t2]
	};
}

const PHRASES = [
	'anyone else stuck on this?',
	'the late penalty seems harsh',
	'is there an extension for this?',
	'the lab machines were down again',
	'the submission system is slow tonight',
	'see the marking rubric',
	'thanks, that fixed it',
	'when are results out?',
	'study group at the library on Thursday',
	'the tutor said the penalty is waived for medical reasons'
];

function noisePost(i, count) {
	const at = START + Math.floor(((i + 0.5) * SPAN) / count);
	const u = rnd(i, 41);
	let forum;
	if (u < 0.5) forum = FORUMS[Math.floor(rnd(i, 42) * 4) * 3 + Math.floor(rnd(i, 43) * 3)];
	else if (u < 0.85)
		forum = FORUMS[(4 + Math.floor(rnd(i, 44) * 36)) * 3 + Math.floor(rnd(i, 45) * 3)];
	else forum = FORUMS[COURSES.length * 3 + Math.floor(rnd(i, 46) * 30)];
	const parts = [PHRASES[Math.floor(rnd(i, 47) * PHRASES.length)]];
	if (rnd(i, 48) < 0.3) parts.push(PHRASES[Math.floor(rnd(i, 49) * PHRASES.length)]);
	if (rnd(i, 50) < 0.05) parts.push(PHRASES[Math.floor(rnd(i, 51) * PHRASES.length)]);
	return {
		at,
		forum: forum.id,
		thread: `t${hash(i, 52) % 200}`,
		body: `${TOPICS[10 + skew(190, i, 53)]}: ${parts.join(' ')}`
	};
}

// ---------------------------------------------------------------------------------------------
// Schema.

const HOME_TABLES = [
	// Today's item store, trimmed to the columns recall reads (agents stage 9, inbox-schema.ts).
	`CREATE TABLE item (
		n INTEGER PRIMARY KEY,
		id TEXT NOT NULL UNIQUE,
		channel TEXT NOT NULL,
		locale TEXT NOT NULL,
		author TEXT NOT NULL,
		subject TEXT,
		body TEXT NOT NULL,
		received_at INTEGER NOT NULL,
		cause_id TEXT,
		meta TEXT
	)`,
	// Proposed.
	`CREATE TABLE entity (
		id INTEGER PRIMARY KEY,
		key TEXT NOT NULL UNIQUE,
		kind TEXT NOT NULL,
		label TEXT,
		hub INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE TABLE alias (
		norm TEXT NOT NULL,
		entity INTEGER NOT NULL,
		PRIMARY KEY (norm, entity)
	) WITHOUT ROWID`,
	// WITHOUT ROWID, keyed by (subject, predicate, valid_from, id): the key is the forward index, so
	// a claim costs 2 rows with an entity object (row + reverse index) and 1 with a literal.
	`CREATE TABLE claim (
		s INTEGER NOT NULL,
		p TEXT NOT NULL,
		valid_from INTEGER NOT NULL,
		id INTEGER NOT NULL,
		o INTEGER,
		v TEXT,
		valid_to INTEGER,
		superseded_by INTEGER,
		src INTEGER NOT NULL,
		span_start INTEGER NOT NULL,
		span_end INTEGER NOT NULL,
		conf INTEGER NOT NULL,
		PRIMARY KEY (s, p, valid_from, id)
	) WITHOUT ROWID`,
	`CREATE TABLE mention (
		e INTEGER NOT NULL,
		src INTEGER NOT NULL,
		PRIMARY KEY (e, src)
	) WITHOUT ROWID`,
	`CREATE TABLE read_ptr (
		id INTEGER PRIMARY KEY,
		place INTEGER NOT NULL,
		address TEXT NOT NULL,
		version INTEGER NOT NULL,
		hash TEXT NOT NULL,
		seen_at INTEGER NOT NULL,
		turn INTEGER
	)`,
	`CREATE TABLE extraction (
		n INTEGER PRIMARY KEY,
		version INTEGER NOT NULL,
		claims TEXT,
		mentions TEXT
	)`,
	`CREATE TABLE day_n (day INTEGER PRIMARY KEY, n INTEGER NOT NULL)`,
	// Spike bookkeeping only: which item n each planted event got. Not part of the design.
	`CREATE TABLE planted (tag TEXT PRIMARY KEY, n INTEGER NOT NULL)`,
	`CREATE TABLE spike_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)`
];

const HOME_INDEXES = [
	`CREATE INDEX item_author_idx ON item (author, n)`,
	`CREATE INDEX item_locale_idx ON item (locale, n)`,
	`CREATE INDEX item_cause_idx ON item (cause_id) WHERE cause_id IS NOT NULL`,
	`CREATE INDEX claim_opf_idx ON claim (o, p, valid_from) WHERE o IS NOT NULL`,
	`CREATE INDEX read_place_idx ON read_ptr (place)`,
	`CREATE VIRTUAL TABLE item_fts USING fts5(
		subject, body,
		content = 'item', content_rowid = 'n',
		tokenize = 'porter unicode61 remove_diacritics 2',
		columnsize = 0
	)`,
	`INSERT INTO item_fts (item_fts) VALUES ('rebuild')`,
	`CREATE TRIGGER item_fts_insert AFTER INSERT ON item BEGIN
		INSERT INTO item_fts (rowid, subject, body) VALUES (new.n, new.subject, new.body);
	END`
];

const WORLD_TABLES = [
	`CREATE TABLE post (
		n INTEGER PRIMARY KEY,
		place TEXT NOT NULL,
		thread TEXT NOT NULL,
		posted_at INTEGER NOT NULL,
		body TEXT NOT NULL
	)`
];
const WORLD_INDEXES = [
	`CREATE INDEX post_place_idx ON post (place, posted_at)`,
	`CREATE VIRTUAL TABLE post_fts USING fts5(
		place, body,
		content = 'post', content_rowid = 'n',
		tokenize = 'porter unicode61 remove_diacritics 2',
		columnsize = 0
	)`,
	`INSERT INTO post_fts (post_fts) VALUES ('rebuild')`
];

// ---------------------------------------------------------------------------------------------
// Measuring.

class Meter {
	/** `reps`: workerd's clock moves in whole milliseconds, so a fast query is timed over repeats. */
	constructor(sql, reps = 1) {
		this.sql = sql;
		this.reps = reps;
		this.steps = [];
	}
	step(name) {
		let step = this.steps.find((s) => s.name === name);
		if (!step) {
			step = {
				name,
				calls: 0,
				rowsRead: 0,
				rowsWritten: 0,
				ms: 0,
				returned: 0,
				bytes: 0,
				sql: null,
				plan: null
			};
			this.steps.push(step);
		}
		return step;
	}
	all(name, query, ...bindings) {
		const step = this.step(name);
		const started = performance.now();
		const cursor = this.sql.exec(query, ...bindings);
		const rows = cursor.toArray();
		for (let r = 1; r < this.reps; r++) this.sql.exec(query, ...bindings).toArray();
		step.ms += (performance.now() - started) / this.reps;
		step.calls++;
		step.rowsRead += cursor.rowsRead;
		step.rowsWritten += cursor.rowsWritten;
		step.returned += rows.length;
		step.bytes += JSON.stringify(rows).length;
		if (!step.plan) {
			step.sql = query.replace(/\s+/g, ' ').trim();
			step.plan = this.sql
				.exec(`EXPLAIN QUERY PLAN ${query}`, ...bindings)
				.toArray()
				.map((row) => row.detail);
		}
		return rows;
	}
	total() {
		return this.steps.reduce(
			(sum, s) => ({
				calls: sum.calls + s.calls,
				rowsRead: sum.rowsRead + s.rowsRead,
				ms: sum.ms + s.ms,
				bytes: sum.bytes + s.bytes
			}),
			{ calls: 0, rowsRead: 0, ms: 0, bytes: 0 }
		);
	}
}

const marks = (n) => Array.from({ length: n }, () => '?').join(', ');

/** Today's search tool's query: terms ANDed, the last one a prefix (domain/item.ts `ftsQueryOf`). */
function ftsQueryOf(q) {
	const terms = q
		.split(/[^\p{L}\p{N}_]+/u)
		.filter(Boolean)
		.slice(0, 12);
	return terms.map((term, i) => `"${term}"${i === terms.length - 1 ? '*' : ''}`).join(' ');
}

/** Seeding ops run once per (op, chunk), so a retried request after a dropped connection is safe. */
const SEEDING = new Set(['init', 'seedItems', 'seedReads', 'seedPosts', 'finish']);
function once(object, input, handler) {
	if (!SEEDING.has(input.op)) return handler.call(object, input);
	object.sql.exec(`CREATE TABLE IF NOT EXISTS spike_done (key TEXT PRIMARY KEY)`);
	const key = `${input.op}:${input.from ?? ''}`;
	if (object.sql.exec(`SELECT 1 FROM spike_done WHERE key = ?`, key).toArray().length)
		return { skipped: true };
	return object.storage.transactionSync(() => {
		const result = handler.call(object, input);
		object.sql.exec(`INSERT INTO spike_done (key) VALUES (?)`, key);
		return result;
	});
}

// ---------------------------------------------------------------------------------------------
// The home.

export class RecallHome {
	constructor(state) {
		this.storage = state.storage;
		this.sql = state.storage.sql;
	}

	async fetch(request) {
		const input = await request.json();
		const handler = this[input.op];
		if (typeof handler !== 'function')
			return new Response(`unknown op ${input.op}`, { status: 400 });
		try {
			return Response.json(once(this, input, handler));
		} catch (error) {
			return new Response(String(error?.stack ?? error), { status: 500 });
		}
	}

	meta(key, fallback = 0) {
		return (
			this.sql.exec(`SELECT value FROM spike_meta WHERE key = ?`, key).toArray()[0]?.value ??
			fallback
		);
	}
	setMeta(key, value) {
		this.sql.exec(`INSERT OR REPLACE INTO spike_meta (key, value) VALUES (?, ?)`, key, value);
	}

	init({ size, bare = false }) {
		const sql = this.sql;
		for (const statement of HOME_TABLES) sql.exec(statement);
		this.storage.transactionSync(() => {
			ENTITIES.forEach((entity, i) => {
				sql.exec(
					`INSERT INTO entity (id, key, kind, label, hub) VALUES (?, ?, ?, ?, ?)`,
					i + 1,
					entity.key,
					entity.kind,
					entity.label,
					ALWAYS_HUBS.has(entity.key) ? 1 : 0
				);
				for (const alias of entity.aliases)
					sql.exec(`INSERT OR IGNORE INTO alias (norm, entity) VALUES (?, ?)`, alias, i + 1);
			});
		});
		const noise = Math.max(0, size - PLAN.items.length);
		this.setMeta('size', size);
		this.setMeta('noise', noise);
		this.setMeta('next_n', 1);
		this.setMeta('planted_at', 0);
		this.setMeta('last_day', 0);
		this.setMeta('bare', bare ? 1 : 0);
		this.setMeta('next_claim', 1);
		return { entities: ENTITIES.length, planted: PLAN.items.length, noise };
	}

	/** Writes one item and what extraction would write for it. Returns rows by table. */
	writeItem(draft, n, at, plantedTag) {
		const sql = this.sql;
		const rows = { item: 0, extraction: 0, claim: 0, mention: 0, day: 0, supersede: 0 };
		const id = `i${n}`;
		let causeId = null;
		if (draft.causeTag)
			causeId = `i${sql.exec(`SELECT n FROM planted WHERE tag = ?`, draft.causeTag).one().n}`;
		const meta = draft.cites ? JSON.stringify({ cites: draft.cites }) : null;
		rows.item += sql.exec(
			`INSERT INTO item (n, id, channel, locale, author, subject, body, received_at, cause_id, meta)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			n,
			id,
			draft.channel,
			draft.locale,
			draft.author,
			draft.subject ?? null,
			draft.body,
			at,
			causeId,
			meta
		).rowsWritten;
		if (plantedTag) sql.exec(`INSERT INTO planted (tag, n) VALUES (?, ?)`, plantedTag, n);

		// A bare home stores what today's home stores for recall: the item and its FTS entry.
		if (this.bare) return rows;
		const day = Math.floor(at / DAY);
		if (day !== this.lastDay) {
			this.lastDay = day;
			rows.day += sql.exec(
				`INSERT OR IGNORE INTO day_n (day, n) VALUES (?, ?)`,
				day,
				n
			).rowsWritten;
		}

		// Extraction: mentions (hubs never get one), claims with spans, and one extraction row.
		const mentionIds = [];
		for (const key of draft.mentions ?? []) {
			if (ALWAYS_HUBS.has(key)) continue;
			const e = idOf(key);
			mentionIds.push(e);
			rows.mention += sql.exec(
				`INSERT OR IGNORE INTO mention (e, src) VALUES (?, ?)`,
				e,
				n
			).rowsWritten;
		}
		const claimIds = [];
		const claims = [...(draft.claims ?? [])];
		if (draft.supersede) claims.push(draft.supersede);
		for (const claim of claims) {
			const label = ENTITIES[idOf(claim.o ?? claim.s) - 1].label ?? '';
			const offset = Math.max(0, draft.body.toLowerCase().indexOf(label.toLowerCase().slice(0, 8)));
			const cursor = sql.exec(
				`INSERT INTO claim (id, s, p, o, v, valid_from, valid_to, superseded_by, src, span_start, span_end, conf)
				 VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
				this.nextClaim,
				idOf(claim.s),
				claim.p,
				claim.o ? idOf(claim.o) : null,
				claim.v ?? null,
				claim.from,
				claim.to ?? null,
				n,
				offset,
				Math.min(draft.body.length, offset + 40),
				90
			);
			const newId = this.nextClaim++;
			rows.claim += cursor.rowsWritten;
			claimIds.push(newId);
			if (claim === draft.supersede) {
				// Close the claim this one replaces: same subject, predicate and object, still current.
				const old = sql
					.exec(
						`SELECT id, valid_from FROM claim WHERE s = ? AND p = ? AND o = ? AND superseded_by IS NULL AND id <> ?
						 ORDER BY valid_from DESC LIMIT 1`,
						idOf(claim.s),
						claim.p,
						idOf(claim.o),
						newId
					)
					.toArray()[0];
				if (old) {
					rows.supersede += sql.exec(
						`UPDATE claim SET superseded_by = ?, valid_to = COALESCE(valid_to, ?)
						 WHERE s = ? AND p = ? AND valid_from = ? AND id = ?`,
						newId,
						at,
						idOf(claim.s),
						claim.p,
						old.valid_from,
						old.id
					).rowsWritten;
				}
			}
		}
		rows.extraction += sql.exec(
			`INSERT INTO extraction (n, version, claims, mentions) VALUES (?, 1, ?, ?)`,
			n,
			claimIds.length ? JSON.stringify(claimIds) : null,
			mentionIds.length ? JSON.stringify(mentionIds) : null
		).rowsWritten;
		return rows;
	}

	/** Seeds noise items [from, to), merging planted items in time order. */
	seedItems({ from, to }) {
		const noise = this.meta('noise');
		let n = this.meta('next_n');
		let p = this.meta('planted_at');
		this.lastDay = this.meta('last_day');
		this.bare = this.meta('bare') === 1;
		this.nextClaim = this.meta('next_claim');
		const started = performance.now();
		this.storage.transactionSync(() => {
			for (let i = from; i < to; i++) {
				const at = START + Math.floor(((i + 0.5) * SPAN) / noise);
				while (p < PLAN.items.length && PLAN.items[p].at <= at) {
					const planted = PLAN.items[p++];
					this.writeItem(planted, n++, planted.at, planted.tag);
				}
				this.writeItem(noiseItem(i, at), n++, at, null);
			}
			if (to >= noise) {
				while (p < PLAN.items.length) {
					const planted = PLAN.items[p++];
					this.writeItem(planted, n++, planted.at, planted.tag);
				}
			}
		});
		this.setMeta('next_n', n);
		this.setMeta('next_claim', this.nextClaim);
		this.setMeta('planted_at', p);
		this.setMeta('last_day', this.lastDay);
		return { items: n - 1, ms: performance.now() - started };
	}

	writeRead(read) {
		const sql = this.sql;
		const id = readIdOf(read.at, read.k);
		let rows = sql.exec(
			`INSERT INTO read_ptr (id, place, address, version, hash, seen_at, turn) VALUES (?, ?, ?, ?, ?, ?, NULL)`,
			id,
			idOf(forumById.get(read.forum).key),
			`place:${read.forum}/thread/${read.thread}`,
			1 + (hash(id % 4294967296, 61) % 400),
			(hash(id % 4294967296, 62) >>> 0).toString(16).padStart(8, '0').repeat(4),
			read.at
		).rowsWritten;
		for (const topic of read.topics) {
			rows += sql.exec(
				`INSERT OR IGNORE INTO mention (e, src) VALUES (?, ?)`,
				idOf(topicKey(topic)),
				-id
			).rowsWritten;
		}
		return rows;
	}

	seedReads({ count }) {
		const started = performance.now();
		this.storage.transactionSync(() => {
			for (let i = 0; i < count; i++) this.writeRead(noiseRead(i, count));
			for (const read of PLAN.reads) this.writeRead(read);
		});
		return { reads: count + PLAN.reads.length, ms: performance.now() - started };
	}

	finish() {
		const started = performance.now();
		for (const statement of HOME_INDEXES) this.sql.exec(statement);
		const counts = {};
		for (const table of [
			'item',
			'entity',
			'alias',
			'claim',
			'mention',
			'read_ptr',
			'extraction',
			'day_n'
		]) {
			counts[table] = this.sql.exec(`SELECT count(*) AS c FROM ${table}`).one().c;
		}
		return { ms: performance.now() - started, counts, bytes: this.sql.databaseSize };
	}

	planted(tag) {
		return this.sql.exec(`SELECT n FROM planted WHERE tag = ?`, tag).toArray()[0]?.n ?? null;
	}

	/** The first item n received on or after a time, from day_n (one row per day). */
	nAt(m, name, at) {
		return (
			m.all(
				name,
				`SELECT n FROM day_n WHERE day >= ? ORDER BY day LIMIT 1`,
				Math.floor(at / DAY)
			)[0]?.n ?? Number.MAX_SAFE_INTEGER
		);
	}

	/** Both acceptance questions as the designed tool sequence. */
	recall({ julyFrom, julyTo, lag }) {
		const m = new Meter(this.sql, 50);
		const owner = m.all('0 resolve the owner', `SELECT id FROM entity WHERE key = ?`, OWNER)[0].id;

		const courses = m.all(
			'1 enrolments overlapping July',
			`SELECT c.o AS course, e.key, e.label FROM claim c JOIN entity e ON e.id = c.o
			 WHERE c.s = ? AND c.p = 'enrolled-in' AND c.valid_from < ? AND c.superseded_by IS NULL
			   AND (c.valid_to IS NULL OR c.valid_to >= ?)`,
			owner,
			julyTo,
			julyFrom
		);

		const assessments = [];
		for (const course of courses) {
			for (const row of m.all(
				'2 assessments due in July',
				`SELECT o AS assessment, valid_from AS due FROM claim
				 WHERE s = ? AND p = 'has-assessment' AND valid_from >= ? AND valid_from < ?
				   AND superseded_by IS NULL`,
				course.course,
				julyFrom,
				julyTo
			)) {
				assessments.push({ ...row, course: course.course, courseKey: course.key });
			}
		}

		const submissions = [];
		for (const a of assessments) {
			for (const row of m.all(
				'3 submissions 3 days late',
				`SELECT o AS submission, valid_from AS at FROM claim
				 WHERE s = ? AND p = 'submitted' AND superseded_by IS NULL
				   AND valid_from > ? AND valid_from <= ?`,
				a.assessment,
				a.due + 2 * DAY,
				a.due + 3 * DAY
			)) {
				submissions.push({ ...row, ...a });
			}
		}

		const penalties = [];
		for (const s of submissions) {
			for (const row of m.all(
				'4 penalties on those submissions',
				`SELECT o AS penalty, v FROM claim WHERE s = ? AND p = 'penalised' AND superseded_by IS NULL`,
				s.submission
			)) {
				penalties.push({ ...row, ...s });
			}
		}

		const challenges = [];
		for (const pen of penalties) {
			for (const row of m.all(
				'5 challenges of those penalties',
				`SELECT c.s AS challenge, c.src, c.valid_from AS at, e.key FROM claim c JOIN entity e ON e.id = c.s
				 WHERE c.o = ? AND c.p = 'challenges' AND c.superseded_by IS NULL`,
				pen.penalty
			)) {
				challenges.push({ ...pen, ...row });
			}
		}

		// Extraction lags arrival: items past the watermark are searched by keyword, bounded by the lag.
		const total = this.meta('next_n') - 1;
		const watermark = total - lag;
		const tail = m.all(
			'6 unextracted tail: scan the items past the watermark',
			`SELECT n FROM item WHERE n > ?
			   AND (body LIKE '%challenge%' OR body LIKE '%appeal%' OR body LIKE '%waive%')
			   AND body LIKE '%penalty%'`,
			watermark
		);

		// Question 2, for each challenge found.
		const answers = [];
		for (const challenge of challenges) {
			const forums = m.all(
				'7 eligible forums: the course has-forum',
				`SELECT c.o AS forum, e.key FROM claim c JOIN entity e ON e.id = c.o
				 WHERE c.s = ? AND c.p = 'has-forum' AND c.superseded_by IS NULL`,
				challenge.course
			);
			const forumIds = forums.map((f) => f.forum);

			// Tier 1: the cause chain. The challenge item cites the read pointer the turn used.
			const source = m.all(
				'8 tier 1: the challenge item',
				`SELECT meta, cause_id FROM item WHERE n = ?`,
				challenge.src
			)[0];
			const cites = source?.meta ? (JSON.parse(source.meta).cites ?? []) : [];
			const tier1 = cites.length
				? m
						.all(
							'9 tier 1: the cited read pointer',
							`SELECT r.id, r.address, r.seen_at, e.key AS forum FROM read_ptr r JOIN entity e ON e.id = r.place
						 WHERE r.id IN (${marks(cites.length)})`,
							...cites
						)
						.filter((row) => forums.some((f) => f.key === row.forum))
				: [];

			// Tier 2: read pointers in the eligible forums and the window, sharing a topic with the challenge.
			const windowFrom = readIdOf(challenge.due - 14 * DAY, 0);
			const windowTo = readIdOf(challenge.at, 7);
			const extraction = m.all(
				"10 tier 2: the challenge item's mentions",
				`SELECT mentions FROM extraction WHERE n = ?`,
				challenge.src
			)[0];
			const mentioned = extraction?.mentions ? JSON.parse(extraction.mentions) : [];
			if (mentioned.length === 0 || forumIds.length === 0) continue;
			const topics = m
				.all(
					"10 tier 2: the challenge item's mentions",
					`SELECT id FROM entity WHERE id IN (${marks(mentioned.length)}) AND kind = 'topic'`,
					...mentioned
				)
				.map((row) => row.id);
			if (topics.length === 0) continue;
			const byForum = m.all(
				'11a tier 2, forum first: reads in eligible forums in the window, joined to topics',
				`SELECT r.id, e.key AS forum, r.address, count(*) AS shared FROM read_ptr r
				 JOIN mention m ON m.src = -r.id AND m.e IN (${marks(topics.length)})
				 JOIN entity e ON e.id = r.place
				 WHERE r.place IN (${marks(forumIds.length)}) AND r.id BETWEEN ? AND ?
				 GROUP BY r.id ORDER BY shared DESC, r.id DESC LIMIT 5`,
				...topics,
				...forumIds,
				windowFrom,
				windowTo
			);
			const byTopic = m.all(
				'11b tier 2, topic first: reads mentioning the topics in the window, in eligible forums',
				`SELECT r.id, e.key AS forum, r.address, count(*) AS shared FROM mention m
				 JOIN read_ptr r ON r.id = -m.src
				 JOIN entity e ON e.id = r.place
				 WHERE m.e IN (${marks(topics.length)}) AND m.src BETWEEN ? AND ?
				   AND r.place IN (${marks(forumIds.length)})
				 GROUP BY r.id ORDER BY shared DESC, r.id DESC LIMIT 5`,
				...topics,
				-windowTo,
				-windowFrom,
				...forumIds
			);
			const candidates = m.all(
				'11c tier 2: candidate reads before topic filter (for scale)',
				`SELECT count(*) AS c FROM read_ptr WHERE place IN (${marks(forumIds.length)}) AND id BETWEEN ? AND ?`,
				...forumIds,
				windowFrom,
				windowTo
			)[0].c;
			answers.push({
				challenge: challenge.key,
				course: challenge.courseKey,
				forums: forums.map((f) => f.key),
				tier1: tier1.map((r) => r.forum),
				tier2ForumFirst: byForum.map((r) => r.forum),
				tier2TopicFirst: byTopic.map((r) => r.forum),
				tier2Candidates: candidates,
				window: [challenge.due - 14 * DAY, challenge.at],
				forumIds: forums.map((f) => f.key.slice('place:'.length))
			});
		}

		return {
			courses: courses.map((c) => c.key),
			assessments: assessments.map((a) => a.assessment),
			late3: submissions.map((s) => s.submission),
			challenges: challenges.map((c) => c.key),
			tailHits: tail.length,
			watermarkLag: lag,
			answers,
			steps: m.steps,
			total: m.total()
		};
	}

	/** Today's tool: keyword search, newest first, 20 a page, until every relevant item is seen. */
	naive({ searches }) {
		const m = new Meter(this.sql);
		const results = [];
		for (const search of searches) {
			const match = ftsQueryOf(search.q);
			const relevant = new Set(
				search.tags.map((tag) => this.planted(tag)).filter((n) => n !== null)
			);
			const found = new Set();
			let before = Number.MAX_SAFE_INTEGER;
			let pages = 0;
			const name = `search "${search.q}"`;
			for (;;) {
				const rows = m.all(
					name,
					`SELECT i.n, substr(i.body, 1, 280) AS head FROM item_fts JOIN item i ON i.n = item_fts.rowid
					 WHERE item_fts MATCH ? AND item_fts.rowid < ? ORDER BY item_fts.rowid DESC LIMIT 21`,
					match,
					before
				);
				pages++;
				for (const row of rows.slice(0, 20)) if (relevant.has(row.n)) found.add(row.n);
				if (
					rows.length <= 20 ||
					(relevant.size > 0 && found.size === relevant.size) ||
					pages >= PAGE_CAP
				)
					break;
				before = rows[19].n;
			}
			const matches = this.sql
				.exec(`SELECT count(*) AS c FROM item_fts WHERE item_fts MATCH ?`, match)
				.one().c;
			results.push({
				q: search.q,
				why: search.why,
				matches,
				pages,
				relevant: relevant.size,
				found: found.size
			});
		}
		return { results, steps: m.steps, total: m.total() };
	}

	/** Hops from hubs: untyped, capped, time-bounded, typed. */
	hubs({ julyFrom, julyTo }) {
		const m = new Meter(this.sql, 5);
		const course = idOf('course:comp2041');
		const owner = idOf(OWNER);
		m.all(
			'untyped hop: every mention of COMP2041',
			`SELECT count(*) AS c FROM mention WHERE e = ? AND src > 0`,
			course
		);
		m.all(
			'capped hop: newest mentions of COMP2041, LIMIT cap + 1',
			`SELECT src FROM mention WHERE e = ? AND src > 0 ORDER BY src DESC LIMIT ?`,
			course,
			DEGREE_CAP + 1
		);
		const lo = this.nAt(m, 'time-bounded hop: July 2026 by day_n', julyFrom);
		const hi = this.nAt(m, 'time-bounded hop: July 2026 by day_n', julyTo);
		m.all(
			'time-bounded hop: mentions of COMP2041 in July 2026',
			`SELECT src FROM mention WHERE e = ? AND src >= ? AND src < ?`,
			course,
			lo,
			hi
		);
		m.all(
			'typed hop: COMP2041 has-assessment',
			`SELECT o FROM claim WHERE s = ? AND p = 'has-assessment'`,
			course
		);
		m.all(
			'untyped hop: every claim about the owner',
			`SELECT count(*) AS c FROM claim WHERE s = ?`,
			owner
		);
		m.all(
			'typed hop: owner enrolled-in',
			`SELECT o FROM claim WHERE s = ? AND p = 'enrolled-in'`,
			owner
		);
		m.all(
			'structural hop: every item from the LMS',
			`SELECT count(*) AS c FROM item WHERE author = ?`,
			LMS
		);
		m.all(
			'resolve "Software Construction"',
			`SELECT e.key FROM alias a JOIN entity e ON e.id = a.entity WHERE a.norm = ?`,
			'software construction'
		);
		m.all(
			'resolve "COMP2041"',
			`SELECT e.key FROM alias a JOIN entity e ON e.id = a.entity WHERE a.norm = ?`,
			'comp2041'
		);
		m.all(
			'resolve "Data Structures" (ambiguous)',
			`SELECT e.key FROM alias a JOIN entity e ON e.id = a.entity WHERE a.norm = ?`,
			'data structures'
		);
		return { steps: m.steps };
	}

	/** Rows and bytes written per arriving item, per claim, per mention, per read, per supersession. */
	writeCost({ count }) {
		const sql = this.sql;
		let n = this.meta('next_n');
		this.lastDay = this.meta('last_day');
		const firstN = n;
		this.nextClaim = this.meta('next_claim');
		const out = { items: count };
		const drafts = [];
		for (let k = 0; k < count; k++) drafts.push(noiseItem(10_000_000 + k, END + k * MINUTE));

		// A: the arrival as today stores it (item + FTS trigger), each its own transaction.
		let size = sql.databaseSize;
		let rows = 0;
		let bodyBytes = 0;
		for (const draft of drafts) {
			const at = END + (n - firstN) * MINUTE;
			bodyBytes += draft.body.length + (draft.subject?.length ?? 0);
			rows += this.storage.transactionSync(
				() =>
					sql.exec(
						`INSERT INTO item (n, id, channel, locale, author, subject, body, received_at, cause_id, meta)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
						n,
						`i${n++}`,
						draft.channel,
						draft.locale,
						draft.author,
						draft.subject ?? null,
						draft.body,
						at
					).rowsWritten
			);
		}
		out.itemRows = rows / count;
		out.itemBytes = (sql.databaseSize - size) / count;
		out.bodyBytes = bodyBytes / count;

		// B: extraction for the same items, each its own transaction (as the RPC back from the Worker).
		size = sql.databaseSize;
		const by = { extraction: 0, claim: 0, mention: 0, day: 0, supersede: 0 };
		let claims = 0;
		let mentions = 0;
		let outputBytes = 0;
		drafts.forEach((draft, k) => {
			const itemN = firstN + k;
			const at = END + k * MINUTE;
			this.storage.transactionSync(() => {
				const day = Math.floor(at / DAY);
				if (day !== this.lastDay) {
					this.lastDay = day;
					by.day += sql.exec(
						`INSERT OR IGNORE INTO day_n (day, n) VALUES (?, ?)`,
						day,
						itemN
					).rowsWritten;
				}
				const ids = [];
				const ms = [];
				for (const key of draft.mentions) {
					if (ALWAYS_HUBS.has(key)) continue;
					ms.push(idOf(key));
					mentions++;
					by.mention += sql.exec(
						`INSERT OR IGNORE INTO mention (e, src) VALUES (?, ?)`,
						idOf(key),
						itemN
					).rowsWritten;
				}
				for (const claim of draft.claims) {
					claims++;
					const cursor = sql.exec(
						`INSERT INTO claim (id, s, p, o, v, valid_from, valid_to, superseded_by, src, span_start, span_end, conf)
						 VALUES (?, ?, ?, ?, NULL, ?, NULL, NULL, ?, 0, 40, 90)`,
						this.nextClaim,
						idOf(claim.s),
						claim.p,
						idOf(claim.o),
						claim.from,
						itemN
					);
					ids.push(this.nextClaim++);
					by.claim += cursor.rowsWritten;
				}
				by.extraction += sql.exec(
					`INSERT INTO extraction (n, version, claims, mentions) VALUES (?, 1, ?, ?)`,
					itemN,
					ids.length ? JSON.stringify(ids) : null,
					ms.length ? JSON.stringify(ms) : null
				).rowsWritten;
			});
			// What the extractor would return for this item: canonical keys, predicates, spans.
			outputBytes += JSON.stringify({
				n: itemN,
				mentions: draft.mentions.filter((key) => !ALWAYS_HUBS.has(key)),
				claims: draft.claims.map((c) => ({
					s: c.s,
					p: c.p,
					o: c.o,
					from: new Date(c.from).toISOString().slice(0, 10),
					span: [0, 40]
				}))
			}).length;
		});
		out.extraction = {
			rowsPerItem: (by.extraction + by.claim + by.mention + by.day) / count,
			byTable: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v / count])),
			claimsPerItem: claims / count,
			mentionsPerItem: mentions / count,
			rowsPerClaim: claims ? by.claim / claims : 0,
			rowsPerMention: mentions ? by.mention / mentions : 0,
			bytesPerItem: (sql.databaseSize - size) / count,
			outputBytesPerItem: outputBytes / count
		};

		// C: a forum thread read: the pointer and its topic mentions.
		size = sql.databaseSize;
		let readRows = 0;
		for (let k = 0; k < count; k++) {
			const read = noiseRead(20_000_000 + k, count);
			read.at = END + k * MINUTE + 7;
			read.k = 5;
			readRows += this.storage.transactionSync(() => this.writeRead(read));
		}
		out.read = { rowsPerRead: readRows / count, bytesPerRead: (sql.databaseSize - size) / count };
		// The pointer alone, without topic mentions.
		size = sql.databaseSize;
		let bare = 0;
		for (let k = 0; k < count; k++) {
			const read = noiseRead(30_000_000 + k, count);
			read.at = END + k * MINUTE + 11;
			read.k = 6;
			read.topics = [];
			bare += this.storage.transactionSync(() => this.writeRead(read));
		}
		out.read.rowsPerBarePointer = bare / count;
		out.read.bytesPerBarePointer = (sql.databaseSize - size) / count;

		// D: a claim superseded (a due date moves): close the old, insert the new.
		const recent = sql
			.exec(
				`SELECT id, s, p, o, valid_from FROM claim WHERE src >= ? AND o IS NOT NULL ORDER BY id LIMIT ?`,
				firstN,
				Math.max(1, Math.floor(count / 5))
			)
			.toArray();
		let supersedeRows = 0;
		for (const old of recent) {
			supersedeRows += this.storage.transactionSync(() => {
				const id = this.nextClaim++;
				const cursor = sql.exec(
					`INSERT INTO claim (id, s, p, o, v, valid_from, valid_to, superseded_by, src, span_start, span_end, conf)
					 VALUES (?, ?, ?, ?, NULL, ?, NULL, NULL, ?, 0, 40, 90)`,
					id,
					old.s,
					old.p,
					old.o,
					old.valid_from + DAY,
					firstN
				);
				return (
					cursor.rowsWritten +
					sql.exec(
						`UPDATE claim SET superseded_by = ?, valid_to = ? WHERE s = ? AND p = ? AND valid_from = ? AND id = ?`,
						id,
						old.valid_from + DAY,
						old.s,
						old.p,
						old.valid_from,
						old.id
					).rowsWritten
				);
			});
		}
		out.supersedeRows = recent.length ? supersedeRows / recent.length : null;

		// E: an entity seen for the first time, with two aliases.
		let entityRows = 0;
		const fresh = Math.max(1, Math.floor(count / 5));
		for (let k = 0; k < fresh; k++) {
			entityRows += this.storage.transactionSync(() => {
				const cursor = sql.exec(
					`INSERT INTO entity (key, kind, label, hub) VALUES (?, 'person', ?, 0) RETURNING id`,
					`person:new${k}@mail.example`,
					`New Person ${k}`
				);
				const id = cursor.one().id;
				return (
					cursor.rowsWritten +
					sql.exec(`INSERT INTO alias (norm, entity) VALUES (?, ?)`, `new person ${k}`, id)
						.rowsWritten +
					sql.exec(`INSERT INTO alias (norm, entity) VALUES (?, ?)`, `new${k}@mail.example`, id)
						.rowsWritten
				);
			});
		}
		out.newEntityRows = entityRows / fresh;

		// The same arrivals' FTS-only searchability, for scale: rows the trigger reports.
		return out;
	}
}

// ---------------------------------------------------------------------------------------------
// The shared world's search index (ADR 0009's World.search), one object for the spike.

export class RecallWorld {
	constructor(state) {
		this.storage = state.storage;
		this.sql = state.storage.sql;
	}

	async fetch(request) {
		const input = await request.json();
		const handler = this[input.op];
		if (typeof handler !== 'function')
			return new Response(`unknown op ${input.op}`, { status: 400 });
		try {
			return Response.json(once(this, input, handler));
		} catch (error) {
			return new Response(String(error?.stack ?? error), { status: 500 });
		}
	}

	init() {
		for (const statement of WORLD_TABLES) this.sql.exec(statement);
		return {};
	}

	seedPosts({ from, to, count }) {
		const started = performance.now();
		this.storage.transactionSync(() => {
			for (let i = from; i < to; i++) {
				const post = noisePost(i, count);
				this.sql.exec(
					`INSERT INTO post (place, thread, posted_at, body) VALUES (?, ?, ?, ?)`,
					post.forum,
					post.thread,
					post.at,
					post.body
				);
			}
			if (to >= count) {
				for (const post of PLAN.posts) {
					this.sql.exec(
						`INSERT INTO post (place, thread, posted_at, body) VALUES (?, ?, ?, ?)`,
						post.forum,
						post.thread,
						post.at,
						post.body
					);
				}
			}
		});
		return { ms: performance.now() - started };
	}

	finish() {
		const started = performance.now();
		for (const statement of WORLD_INDEXES) this.sql.exec(statement);
		const perForum = this.sql
			.exec(`SELECT place, count(*) AS c FROM post GROUP BY place ORDER BY c DESC LIMIT 3`)
			.toArray();
		return {
			ms: performance.now() - started,
			posts: this.sql.exec(`SELECT count(*) AS c FROM post`).one().c,
			busiest: perForum,
			bytes: this.sql.databaseSize
		};
	}

	/** Tier 3: one bounded search over the eligible forums' shared index. No forum object wakes. */
	search({ forums, terms, from, to }) {
		const m = new Meter(this.sql, 50);
		const match = `place : (${forums.join(' OR ')}) AND body : (${terms})`;
		const rows = m.all(
			'12 tier 3: shared index search, eligible forums, window',
			`SELECT p.place, p.thread, p.posted_at FROM post_fts f JOIN post p ON p.n = f.rowid
			 WHERE post_fts MATCH ? AND p.posted_at BETWEEN ? AND ? ORDER BY f.rowid DESC LIMIT 20`,
			match,
			from,
			to
		);
		return { hits: rows, steps: m.steps, total: m.total() };
	}

	/** Naive question 2: open each forum and read its posts in the window (or in all time). */
	scan({ forums, from, to, words }) {
		const m = new Meter(this.sql, 3);
		const hits = [];
		for (const forum of forums) {
			const rows = m.all(
				"scan each forum's posts",
				`SELECT place, thread, body FROM post WHERE place = ? AND posted_at BETWEEN ? AND ?`,
				forum,
				from,
				to
			);
			for (const row of rows) {
				const body = row.body.toLowerCase();
				if (words.every((word) => body.includes(word)))
					hits.push({ place: row.place, thread: row.thread });
			}
		}
		return { forumsOpened: forums.length, hits, steps: m.steps, total: m.total() };
	}

	forums() {
		return this.sql
			.exec(`SELECT DISTINCT place FROM post`)
			.toArray()
			.map((row) => row.place);
	}
}

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		const [kind, name] = url.pathname.slice(1).split('/');
		const namespace = kind === 'world' ? env.WORLD : env.HOME;
		return namespace.get(namespace.idFromName(name)).fetch(request);
	}
};
