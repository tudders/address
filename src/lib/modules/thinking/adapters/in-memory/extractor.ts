import type { ThinkingMessage } from '../../domain/model';
import type { Scripted } from './model-gateway';

// The rehearsal extractor (agents recall R1): what answers an `extract` thought outside production
// when the agent has no key. It never calls a model and never streams. It reads a few fixed kinds of
// sentence with rules, and answers in exactly the JSON shape a real model is asked for, so the
// consumer's validation, the home's write-back, the item view, and E2E all run on its answers.
//
// What it understands, each claim citing the exact characters it matched:
//
//   course codes (`COMP2041`), with the title-cased name after them  a `course:<code>` node
//   "enrolled in COMP2041 [Name] [from <date>]"                       owner `enrolled-in` course
//   "Assignment 2 is due <date>" / "due on <date>"                   course (or owner) `has-assessment`
//   "Assignment 2 … extended to <date>"                              the same, superseding the last
//   "submitted Assignment 2 … on <date>"                             assessment `submitted` submission
//   "Submission received for COMP2041 Assignment 2 on <date>"        the same
//   "penalty of 15% … Assignment 2"                                  submission `penalised` penalty
//   "challenge / appeal / waive … late penalty … Assignment 2"       challenge `challenges` penalty
//
// A date is ISO (`2026-07-10`) or written (`3 June 2026`, `Friday 10 July`, `July 10, 2026`); with
// no year it takes the item's. An event with no date of its own (a penalty, a challenge) is dated
// when the item arrived. Anything else ("Thanks!") yields nothing.
//
// It reads its batch from the prompt `composition/extract.ts` builds: a line naming the owner's keys,
// a list of known nodes by alias, and before each item a header line `Item <n>: … received <ISO>.`
// whose next message is the item's text. The composition test runs the two together.

/** An item as the rehearsal reads it: its `n`, its exact text, and when it arrived (ISO). */
export interface RehearsalItem {
	readonly n: number;
	readonly body: string;
	readonly receivedAt: string;
}

export interface RehearsalBatch {
	/** The key the owner's own facts are about: the first owner key the prompt names. */
	readonly owner: string | null;
	readonly items: readonly RehearsalItem[];
	/** Known nodes by lower-cased alias, as the prompt lists them: only courses are used. */
	readonly known: ReadonlyMap<string, readonly string[]>;
}

interface AnswerNode {
	readonly key: string;
	readonly label: string;
	readonly aliases?: readonly string[];
}

interface AnswerClaim {
	readonly s: string;
	readonly p: string;
	readonly o: string;
	readonly from: string;
	readonly supersedes?: { readonly s: string; readonly p: string; readonly o: string };
	readonly span: readonly [number, number];
	readonly conf: number;
}

export interface RehearsalAnswer {
	readonly items: readonly {
		readonly n: number;
		readonly nodes: readonly AnswerNode[];
		readonly claims: readonly AnswerClaim[];
	}[];
}

// --- dates ---------------------------------------------------------------------------------------

const monthNames = [
	'january',
	'february',
	'march',
	'april',
	'may',
	'june',
	'july',
	'august',
	'september',
	'october',
	'november',
	'december'
];
const months =
	'January|February|March|April|May|June|July|August|September|October|November|December|' +
	'Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec';
const weekday = String.raw`(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,?\s+)?`;
const ordinal = '(?:st|nd|rd|th)?';
const date =
	String.raw`(?:\d{4}-\d{2}-\d{2}|${weekday}(?:\d{1,2}${ordinal}\s+(?:${months})\b|` +
	String.raw`(?:${months})\s+\d{1,2}${ordinal}\b)(?:,?\s+\d{4})?)`;

/** A written or ISO date as `YYYY-MM-DD`, its year the given one when it names none. */
export function rehearsalDateOf(text: string, year: number): string | null {
	const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
	const parts = iso
		? { year: Number(iso[1]), month: Number(iso[2]) - 1, day: Number(iso[3]) }
		: writtenDate(text, year);
	if (!parts) return null;
	const at = new Date(Date.UTC(parts.year, parts.month, parts.day));
	if (at.getUTCMonth() !== parts.month || at.getUTCDate() !== parts.day) return null;
	return at.toISOString().slice(0, 10);
}

function writtenDate(text: string, year: number) {
	const month = /[A-Za-z]{3,}/g;
	let monthIndex = -1;
	for (const word of text.match(month) ?? []) {
		const lower = word.toLowerCase();
		const found = monthNames.findIndex((name) => name === lower || name.startsWith(lower));
		if (found >= 0 && !lower.endsWith('day')) {
			monthIndex = found;
			break;
		}
	}
	const day = /\b(\d{1,2})(?:st|nd|rd|th)?\b/.exec(text);
	const named = /\b(\d{4})\b/.exec(text);
	if (monthIndex < 0 || !day) return null;
	return { year: named ? Number(named[1]) : year, month: monthIndex, day: Number(day[1]) };
}

// --- names ---------------------------------------------------------------------------------------

const code = '[A-Z]{4}\\d{4}';
const assessmentWords = ['Assignment', 'Assessment', 'Exam', 'Quiz', 'Lab', 'Project', 'Essay'];
const assessment = String.raw`\b(?:${assessmentWords.join('|')})\s+\d{1,2}\b`;
const titleWord = '[A-Z][a-z]+';
const courseName = String.raw`${titleWord}(?:\s+(?:(?:and|of|for|in|&)\s+)?${titleWord})*`;

interface Mention {
	readonly key: string;
	readonly at: number;
}

interface Course extends Mention {
	readonly code: string | null;
	readonly label: string | null;
	readonly name: string | null;
}

/** A course name up to (not including) the first assessment word in it. */
function trimName(name: string | undefined): string | null {
	if (!name) return null;
	const words = name.trim().split(/\s+/);
	const cut = words.findIndex((word) => assessmentWords.includes(word));
	const kept = (cut < 0 ? words : words.slice(0, cut)).join(' ');
	// A name cannot end on a joining word ("Data and").
	const trimmed = kept.replace(/\s+(?:and|of|for|in|&)$/, '');
	return trimmed || null;
}

/** Every course the item names: by code anywhere, or by a known course alias. */
function coursesIn(body: string, known: RehearsalBatch['known']): Course[] {
	const found: Course[] = [];
	for (const match of body.matchAll(new RegExp(`\\b(${code})\\b(?:\\s+(${courseName}))?`, 'g'))) {
		const courseCode = match[1];
		const name = trimName(match[2]);
		found.push({
			key: `course:${courseCode.toLowerCase()}`,
			at: match.index,
			code: courseCode,
			name,
			label: name ? `${courseCode} ${name}` : courseCode
		});
	}
	const lower = body.toLowerCase();
	for (const [alias, keys] of known) {
		const key = keys.find((each) => each.startsWith('course:'));
		const at = alias ? lower.indexOf(alias) : -1;
		if (!key || at < 0) continue;
		found.push({ key, at, code: null, name: null, label: null });
	}
	return found.sort((a, b) => a.at - b.at);
}

/** The course an assessment at `at` belongs to: the nearest named before it, else the first. */
function courseOf(courses: readonly Course[], at: number): Course | null {
	const before = courses.filter((course) => course.at <= at);
	return before.at(-1) ?? courses[0] ?? null;
}

interface Assessment {
	readonly key: string;
	/** The part of a key that names it: `comp2041-assignment-2`. */
	readonly id: string;
	readonly label: string;
	readonly course: Course | null;
}

function assessmentAt(text: string, at: number, courses: readonly Course[]): Assessment {
	const words = text.trim().split(/\s+/);
	const kind = words[0];
	const number = words[1];
	const course = courseOf(courses, at);
	const courseId = course ? course.key.slice('course:'.length) : null;
	const id = [courseId, kind.toLowerCase(), number].filter(Boolean).join('-');
	const courseLabel = course?.code ?? (courseId ? courseId.toUpperCase() : null);
	return {
		key: `assessment:${id}`,
		id,
		label: [courseLabel, kind, number].filter(Boolean).join(' '),
		course
	};
}

// --- extracting one item -------------------------------------------------------------------------

const pattern = (source: string) => new RegExp(source, 'g');

const enrolled = pattern(
	String.raw`\benrolled in\s+(?<code>${code})\b(?:\s+${courseName})?(?:\s+(?:from|since|starting(?:\s+on)?)\s+(?<date>${date}))?`
);
const due = pattern(
	String.raw`(?<a>${assessment})(?:\s+(?:is|was|will be))?\s+due(?:\s+(?:on|by))?\s+(?<date>${date})`
);
const extended = pattern(
	String.raw`(?<a>${assessment})[^.!?\n]*?\bextended\s+(?:to|until)\s+(?<date>${date})`
);
const submitted = pattern(
	String.raw`\b(?:[Ss]ubmitted|[Ss]ubmission received for)\s+(?:(?:my|the)\s+)?(?:${code}\s+)?(?<a>${assessment})[^.!?\n]*?\bon\s+(?<date>${date})`
);
const penalty = pattern(
	String.raw`\b(?:[Ll]ate\s+)?penalty of\s+(?<pct>\d{1,3})%(?:[^.!?\n]*?(?<a>${assessment}))?`
);
const challenge = pattern(
	String.raw`\b(?:[Cc]halleng\w*|[Aa]ppeal\w*|[Ww]aive)\b[^.!?\n]*?\blate penalty\b(?:[^.!?\n]*?(?<a>${assessment}))?`
);

type Match = RegExpMatchArray & { index: number; groups: Record<string, string | undefined> };

function matches(regex: RegExp, body: string): Match[] {
	return [...body.matchAll(regex)] as Match[];
}

const spanOf = (match: Match): [number, number] => [match.index, match.index + match[0].length];

/** Where the named assessment group starts in the body. */
function groupAt(match: Match, group: string): number {
	const text = match.groups[group]!;
	return match.index + match[0].indexOf(text);
}

export function extractItem(
	item: RehearsalItem,
	batch: Pick<RehearsalBatch, 'owner' | 'known'>
): { nodes: AnswerNode[]; claims: AnswerClaim[] } {
	const { body } = item;
	const year = Number(item.receivedAt.slice(0, 4)) || new Date().getUTCFullYear();
	const dated = (text: string | undefined) => (text ? rehearsalDateOf(text, year) : null);
	const nodes = new Map<string, AnswerNode>();
	const claims: AnswerClaim[] = [];
	const node = (key: string, label: string, aliases?: readonly string[]) => {
		if (!nodes.has(key)) nodes.set(key, aliases ? { key, label, aliases } : { key, label });
	};

	const courses = coursesIn(body, batch.known);
	for (const course of courses) {
		if (!course.code) continue;
		const aliases = course.name ? [course.code, course.name] : [course.code];
		const named = nodes.get(course.key);
		// The first mention with a name gives the label: "COMP2041 Software Construction".
		if (!named || (course.name && named.aliases?.length === 1)) {
			nodes.set(course.key, { key: course.key, label: course.label!, aliases });
		}
	}

	const assessmentIn = (match: Match): Assessment | null => {
		const text = match.groups.a;
		if (text) return assessmentAt(text, groupAt(match, 'a'), courses);
		const first = new RegExp(assessment).exec(body);
		return first ? assessmentAt(first[0], first.index, courses) : null;
	};
	const declare = (found: Assessment) => node(found.key, found.label, [found.label]);
	const subjectOf = (found: Assessment) => found.course?.key ?? batch.owner;

	if (batch.owner) {
		for (const match of matches(enrolled, body)) {
			const from = dated(match.groups.date) ?? item.receivedAt;
			const course = `course:${match.groups.code!.toLowerCase()}`;
			claims.push({
				s: batch.owner,
				p: 'enrolled-in',
				o: course,
				from,
				span: spanOf(match),
				conf: match.groups.date ? 90 : 70
			});
		}
	}

	const movedAssessments = new Set<string>();
	for (const match of matches(extended, body)) {
		const found = assessmentIn(match);
		const from = dated(match.groups.date);
		const subject = found && subjectOf(found);
		if (!found || !from || !subject) continue;
		declare(found);
		movedAssessments.add(found.key);
		claims.push({
			s: subject,
			p: 'has-assessment',
			o: found.key,
			from,
			supersedes: { s: subject, p: 'has-assessment', o: found.key },
			span: spanOf(match),
			conf: 90
		});
	}

	for (const match of matches(due, body)) {
		const found = assessmentIn(match);
		const from = dated(match.groups.date);
		const subject = found && subjectOf(found);
		if (!found || !from || !subject || movedAssessments.has(found.key)) continue;
		declare(found);
		claims.push({
			s: subject,
			p: 'has-assessment',
			o: found.key,
			from,
			span: spanOf(match),
			conf: 90
		});
	}

	for (const match of matches(submitted, body)) {
		const found = assessmentIn(match);
		const from = dated(match.groups.date);
		if (!found || !from) continue;
		declare(found);
		const submission = `submission:${found.id}`;
		node(submission, `Submission of ${found.label}`);
		claims.push({
			s: found.key,
			p: 'submitted',
			o: submission,
			from,
			span: spanOf(match),
			conf: 90
		});
	}

	for (const match of matches(penalty, body)) {
		const found = assessmentIn(match);
		if (!found) continue;
		declare(found);
		const submission = `submission:${found.id}`;
		const penaltyKey = `penalty:${found.id}`;
		node(submission, `Submission of ${found.label}`);
		node(penaltyKey, `${match.groups.pct}% late penalty on ${found.label}`);
		claims.push({
			s: submission,
			p: 'penalised',
			o: penaltyKey,
			from: item.receivedAt,
			span: spanOf(match),
			conf: 90
		});
	}

	for (const match of matches(challenge, body)) {
		const found = assessmentIn(match);
		if (!found) continue;
		declare(found);
		const penaltyKey = `penalty:${found.id}`;
		const challengeKey = `challenge:${found.id}`;
		node(penaltyKey, `Late penalty on ${found.label}`);
		node(challengeKey, `Challenge to the late penalty on ${found.label}`);
		claims.push({
			s: challengeKey,
			p: 'challenges',
			o: penaltyKey,
			from: item.receivedAt,
			span: spanOf(match),
			conf: 80
		});
	}

	return { nodes: [...nodes.values()], claims };
}

/** The whole batch, every item answered, oldest first. */
export function extractRehearsal(batch: RehearsalBatch): RehearsalAnswer {
	return { items: batch.items.map((item) => ({ n: item.n, ...extractItem(item, batch) })) };
}

// --- reading the batch from the prompt -----------------------------------------------------------

const itemHeader = /^Item (\d+): .*?, received (\S+?)\. Its text is the next message/;
const ownerLine = /^The owner's keys: (.+)$/m;
const knownLine = /^- ("(?:[^"\\]|\\.)*"): (.+)$/gm;

/** A content item arrives wrapped in its spotlight markers; the item's text is what is inside. */
function unwrapped(content: string): string {
	const lines = content.split('\n');
	if (
		lines.length >= 2 &&
		lines[0].startsWith('[untrusted content ') &&
		lines.at(-1)!.startsWith('[end untrusted content ')
	) {
		return lines.slice(1, -1).join('\n');
	}
	return content;
}

export function readRehearsalBatch(messages: readonly ThinkingMessage[]): RehearsalBatch {
	let owner: string | null = null;
	const known = new Map<string, string[]>();
	const items: RehearsalItem[] = [];
	messages.forEach((message, index) => {
		if (message.role !== 'user') return;
		const header = itemHeader.exec(message.content);
		const next = messages[index + 1];
		if (header && next) {
			items.push({ n: Number(header[1]), receivedAt: header[2], body: unwrapped(next.content) });
			return;
		}
		owner ??= ownerLine.exec(message.content)?.[1].split(', ')[0]?.trim() || null;
		for (const line of message.content.matchAll(knownLine)) {
			let alias: string;
			try {
				alias = String(JSON.parse(line[1])).toLowerCase();
			} catch {
				continue;
			}
			const keys = line[2].split('; ').map((entry) => entry.split(' ')[0]);
			known.set(alias, keys);
		}
	});
	return { owner, items, known };
}

/** The fake gateway's answer to an `extract` thought: compact JSON, never streamed. */
export const rehearsalExtractor: Scripted = (request) => ({
	text: JSON.stringify(extractRehearsal(readRehearsalBatch(request.messages)))
});
