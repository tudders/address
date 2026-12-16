import type { ThinkingMessage, ToolCall } from '../../domain/model';
import type { ModelRequest } from '../../ports/model-gateway';
import type { Scripted } from './model-gateway';
import { rehearse } from './model-gateway';

// The fake model (agents stage 6, recall R2): a scripted planner that answers `plan` turns outside
// production when an agent has no key. Since recall R2 it answers with native tool calls, exactly as
// a real model must (decision 1): an action is a `create_forum` or `post` call, a look-up a recall
// tool or `read_thread`, and the reply is plain text. Each step reads the answers it was given and
// chooses the next call from them, so rehearsal and E2E run the whole loop (the executor, the home,
// the places, the meters) without a model or a key. Its replies are built only from those answers.
//
// It understands these, read from the turn's root (the last user message before the loop):
//
//   Create a [public] forum called <title>                → create_forum
//   Post "<body>" in <forum>                               → post
//   Read the thread "<title>" in <forum>                   → read_thread (the listing, then the
//                                                            thread), then the posts, quoted
//   Read the thread "<title>" in <forum>, then post "<body>" in <forum>
//                                                          → the same, then post
//   Which courses was I enrolled in, … which forum?        → acceptance question 1: claims down the
//                                                            chain (enrolled-in, has-assessment,
//                                                            submitted, penalised, challenges), then
//                                                            cause
//   Which forum was my [COURSE] … challenge …?             → the chain (to the named course, if
//                                                            any), then cause (tier 1); else the
//                                                            course's forums, reads in them (tier
//                                                            2), then their listings and one
//                                                            thread (never read); tail when the
//                                                            chain finds no challenge
//   … challenges in <Month> …                              → tail, else the chain
//   Look up everything about <X>, one fact at a time       → resolve, then one claims a step until
//                                                            the turn's look-ups are spent
//
// A mail or webhook turn (agents stage 7) wraps the instruction in a header, so each sentence is
// also looked for in the message's paragraphs and lines, newest first. "I" is the key the turn's
// system prompt names ("The person asking you is <key>:"), and "in July" is the July at or before
// the date it gives ("Today is <date>"). A step that may call no tool (`toolChoice: 'none'`, the
// turn's last) answers with what it has. Anything else, and any turn offered no tools, is answered
// as the stage 3 rehearsal does: plain text, which is a plain reply and never acts.

const DAY = 86_400_000;
const lookUps = 12;

const createForum =
	/^\s*create an? (public |organisation |organization )?forum (?:called|named) ["“']?(.+?)["”']?[.!]?\s*$/i;
const post = /^\s*post ["“'‘](.+?)["”'’] (?:in|to) ["“'‘]?(.+?)["”'’]?[.!]?\s*$/is;
const readThenPost =
	/^\s*read the thread ["“'‘](.+?)["”'’] in ["“'‘]?([^\s"”'’,]+)["”'’]?(?:,?\s*(?:and\s+)?then post ["“'‘](.+?)["”'’] (?:in|to) ["“'‘]?([^\s"”'’]+?)["”'’]?)?[.!]?\s*$/is;
const question1 = /which courses (?:was|am|were) i enrolled in/i;
const whichForum = /which forum\b.*\bchalleng/i;
const challengesIn =
	/\bchallenges?\b.*\bin (january|february|march|april|may|june|july|august|september|october|november|december)\b/i;
const everything = /^\s*look up everything about (.+?),? one fact at a time[.!]?\s*$/i;

const months = [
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

type Json = Record<string, unknown>;

/** One call the loop made and what it was answered: the answer's data and its content pieces. */
interface Answered {
	readonly name: string;
	readonly args: Json;
	readonly data: Json;
	readonly pieces: readonly string[];
}

interface Turn {
	readonly request: ModelRequest;
	readonly system: string;
	/** The instruction being answered: the sentence that matched, or the whole root. */
	readonly root: string;
	readonly answers: readonly Answered[];
	/** Model steps that made calls so far. */
	readonly steps: number;
	readonly offered: ReadonlySet<string>;
	/** Whether this step may call a tool. */
	readonly free: boolean;
}

/** What one step answers: words, and the calls it makes. */
interface Step {
	readonly text: string;
	readonly calls?: readonly { readonly name: string; readonly args: Json }[];
}

const isRecord = (value: unknown): value is Json =>
	typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
/**
 * An answer's rows. A `claims` answer also lists what each current fact replaced (`current: false`);
 * the planner reasons only from what is current, so those are left out.
 */
const rowsOf = (data: Json, key = 'rows'): Json[] =>
	Array.isArray(data[key])
		? (data[key] as unknown[]).filter(isRecord).filter((row) => row.current !== false)
		: [];

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

/**
 * A tool message's content as the thinking spotlight renders it: the answer's data (JSON), then
 * each content piece in a marked block. Pieces it cannot find stay unread, never guessed at.
 */
function answerOf(content: string): { data: Json; pieces: string[] } {
	const marker = content.indexOf('\n[untrusted content');
	const head = marker < 0 ? content : content.slice(0, marker);
	const data = parseJson(head.trim());
	const pieces: string[] = [];
	const block =
		/\[untrusted content (\S+) #(\d+)[^\]\n]*\]\n?([\s\S]*?)\n?\[end untrusted content \1\]/g;
	for (const match of content.matchAll(block)) pieces[Number(match[2])] = match[3].trim();
	return { data: isRecord(data) ? data : {}, pieces };
}

/** The whole message, then its paragraphs and its lines, last first: where an instruction may sit. */
function candidates(said: string): string[] {
	const paragraphs = said.split(/\n\s*\n/).reverse();
	const lines = said.split('\n').reverse();
	return [said, ...paragraphs, ...lines].map((part) => part.trim()).filter(Boolean);
}

const sentences = [
	createForum,
	post,
	readThenPost,
	question1,
	whichForum,
	challengesIn,
	everything
];

function turnOf(request: ModelRequest): Turn {
	const messages: readonly ThinkingMessage[] = request.messages;
	const loopStart = messages.findIndex(
		(message) => message.role === 'assistant' && (message.toolCalls?.length ?? 0) > 0
	);
	const before = loopStart < 0 ? messages : messages.slice(0, loopStart);
	const said = [...before].reverse().find((message) => message.role === 'user')?.content ?? '';
	const root =
		candidates(said.trim()).find((part) => sentences.some((sentence) => sentence.test(part))) ??
		said.trim();

	const calls = new Map<string, ToolCall>();
	const answers: Answered[] = [];
	let steps = 0;
	for (const message of loopStart < 0 ? [] : messages.slice(loopStart)) {
		if (message.role === 'assistant' && message.toolCalls?.length) {
			steps++;
			for (const call of message.toolCalls) calls.set(call.id, call);
		}
		if (message.role !== 'tool') continue;
		const call = calls.get(message.toolCallId);
		if (!call) continue;
		const args = parseJson(call.arguments);
		answers.push({
			name: call.name,
			args: isRecord(args) ? args : {},
			...answerOf(message.content)
		});
	}

	return {
		request,
		system: messages.find((message) => message.role === 'system')?.content ?? '',
		root,
		answers,
		steps,
		offered: new Set(request.tools?.map((tool) => tool.name) ?? []),
		free: request.toolChoice !== 'none'
	};
}

// --- reading answers ----------------------------------------------------------------------------

/** A quotation: inline words, or the content piece it points at. */
function quoted(answer: Answered, quote: unknown): string | null {
	if (typeof quote === 'string') return quote;
	if (isRecord(quote) && typeof quote.content === 'number') {
		return answer.pieces[quote.content] ?? null;
	}
	return null;
}

const day = (iso: unknown) => {
	const at = Date.parse(str(iso) ?? '');
	if (!Number.isFinite(at)) return null;
	const date = new Date(at);
	return `${date.getUTCDate()} ${months[date.getUTCMonth()][0].toUpperCase()}${months[date.getUTCMonth()].slice(1)} ${date.getUTCFullYear()}`;
};

const errorOf = (answer: Answered | undefined) => (answer ? str(answer.data.error) : null);

/** How current memory is, from the newest recall answer that says. */
function currency(turn: Turn): string {
	const header = [...turn.answers].reverse().find((answer) => 'asOf' in answer.data);
	if (!header) return '';
	const lag = typeof header.data.lag === 'number' ? header.data.lag : 0;
	const asOf = day(header.data.asOf);
	if (lag === 0) return '';
	return ` My memory is current to ${asOf ?? 'nothing yet'}; ${lag} newer item${lag === 1 ? ' is' : 's are'} not remembered yet.`;
}

// --- the facts the turn's system prompt gives -----------------------------------------------------

const askerOf = (turn: Turn) => /The person asking you is (\S+):\s/.exec(turn.system)?.[1] ?? null;

function todayOf(turn: Turn): Date {
	const given = /Today is (\d{4}-\d{2}-\d{2})/.exec(turn.system)?.[1];
	return given ? new Date(`${given}T00:00:00Z`) : new Date();
}

/** A month named in the question, at or before today: its first and last day. */
function monthWindow(turn: Turn, name: string): { from: string; to: string } {
	const today = todayOf(turn);
	const month = months.indexOf(name.toLowerCase());
	const year = month <= today.getUTCMonth() ? today.getUTCFullYear() : today.getUTCFullYear() - 1;
	const from = new Date(Date.UTC(year, month, 1));
	const to = new Date(Date.UTC(year, month + 1, 0));
	return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

/** The 183 days to today: a question that names no month. */
function recentWindow(turn: Turn): { from: string; to: string } {
	const today = todayOf(turn).getTime();
	const iso = (at: number) => new Date(at).toISOString().slice(0, 10);
	return { from: iso(today - 182 * DAY), to: iso(today) };
}

// --- the steps ------------------------------------------------------------------------------------

const used = (turn: Turn) =>
	turn.answers.filter((answer) => !['create_forum', 'post'].includes(answer.name)).length;

/** Calls this step may still make, within the turn's look-ups. */
function within(turn: Turn, calls: NonNullable<Step['calls']>): NonNullable<Step['calls']> {
	return calls.slice(0, Math.max(0, lookUps - used(turn)));
}

/** The answers to `claims` calls with this predicate, by the key they asked about. */
function claimsAnswers(turn: Turn, predicate: string): Map<string, Answered> {
	const found = new Map<string, Answered>();
	for (const answer of turn.answers) {
		if (answer.name !== 'claims' || answer.args.predicate !== predicate) continue;
		const key = str(answer.args.subject) ?? str(answer.args.object);
		if (key) found.set(key, answer);
	}
	return found;
}

function action(turn: Turn, name: 'create_forum' | 'post', args: Json, text: string): Step {
	const answered = turn.answers.find((answer) => answer.name === name);
	// The action was answered rather than run (one action only, or invalid): say so, never retry.
	if (answered) return { text: `I could not do that: ${str(answered.data.message) ?? 'refused'}.` };
	if (!turn.free || !turn.offered.has(name)) return { text };
	return { text, calls: [{ name, args }] };
}

/** "Read the thread 'T' in F" (and "then post 'B' in G"). */
function readThread(turn: Turn, match: RegExpExecArray): Step {
	const [, title, forum, body, target] = match;
	const reads = turn.answers.filter((answer) => answer.name === 'read_thread');
	const last = reads.at(-1);
	const error = errorOf(last);
	if (error) return { text: `I couldn't read ${forum}: ${str(last!.data.message) ?? error}.` };
	const thread = reads.find((answer) => Array.isArray(answer.data.posts));

	if (thread) {
		if (body && target) {
			return action(turn, 'post', { place: target, body }, `Posting in ${target}.`);
		}
		const posts = rowsOf(thread.data, 'posts').map((row) => {
			const words = quoted(thread, row.text) ?? '(not shown)';
			return `- ${str(row.by) ?? 'someone'}, ${day(row.at) ?? 'undated'}: "${words}"`;
		});
		// A title and a forum label are members' words: content pieces, like the posts.
		const named = quoted(thread, (thread.data.thread as Json | undefined)?.title) ?? title;
		const heading = `The thread "${named}" in ${quoted(thread, thread.data.forumLabel) ?? forum}, up to version ${thread.data.version}`;
		return {
			text: posts.length ? `${heading}, says:\n${posts.join('\n')}` : `${heading}, has no posts.`
		};
	}

	if (!turn.free || !turn.offered.has('read_thread')) {
		return { text: `I could not read the thread "${title}" in ${forum} in this turn.` };
	}
	const listing = reads.find((answer) => Array.isArray(answer.data.threads));
	if (!listing) {
		return {
			text: `Looking for the thread "${title}" in ${forum}.`,
			calls: within(turn, [{ name: 'read_thread', args: { place: forum } }])
		};
	}
	const wanted = title.trim().toLowerCase();
	const found = rowsOf(listing.data, 'threads').find(
		(row) => (quoted(listing, row.title) ?? '').trim().toLowerCase() === wanted
	);
	if (!found) return { text: `I couldn't find the thread "${title}" in ${forum}.` };
	return {
		text: `Reading "${title}".`,
		calls: within(turn, [{ name: 'read_thread', args: { place: forum, thread: found.id } }])
	};
}

interface Chain {
	readonly window: { from: string; to: string };
	/** Days late a submission must be, exactly (2 < late ≤ 3); null: any late submission. */
	readonly lateDays: number | null;
	/** Only assessments whose label holds this, e.g. "Assignment 2". */
	readonly assessment: string | null;
	/** Only this course's key (`course:comp2041`), when the question names its code. */
	readonly course?: string | null;
}

interface Found {
	courses: { key: string; label: string }[];
	late: {
		assessment: string;
		due: string;
		at: string;
		days: number;
		penalty: string | null;
		amount: string | null;
	}[];
	challenges: { penalty: string; key: string; item: string; at: string }[];
	cause: Answered | null;
}

/**
 * The designed sequence (plan, "Question 1"): claims down the chain from the person asking, each
 * hop for every key the last one found, all in one step; then `cause` of the first challenge.
 * Returns the next calls, or null when the chain is done (or out of look-ups), with what it found.
 */
function chain(turn: Turn, options: Chain): { calls: Step['calls'] | null; found: Found } {
	const owner = askerOf(turn);
	const found: Found = { courses: [], late: [], challenges: [], cause: null };
	if (!owner) return { calls: null, found };
	const window = options.window;
	const hop = (
		predicate: string,
		keys: readonly string[],
		side: 'subject' | 'object',
		windowed: boolean
	) => {
		const answered = claimsAnswers(turn, predicate);
		const missing = keys.filter((key) => !answered.has(key));
		return {
			answered,
			calls: missing.map((key) => ({
				name: 'claims',
				args: { [side]: key, predicate, ...(windowed ? window : {}) }
			}))
		};
	};

	const enrolled = hop('enrolled-in', [owner], 'subject', true);
	if (enrolled.calls.length) return { calls: enrolled.calls, found };
	const enrolledAnswer = enrolled.answered.get(owner)!;
	const courseRows = rowsOf(enrolledAnswer.data);
	// Labels are quotes (rule 5d): inline, or a content piece of the answer.
	found.courses = courseRows.flatMap((row) =>
		str(row.object) && (!options.course || row.object === options.course)
			? [
					{
						key: row.object as string,
						label: quoted(enrolledAnswer, row.objectLabel) ?? (row.object as string)
					}
				]
			: []
	);

	const assessed = hop(
		'has-assessment',
		found.courses.map((course) => course.key),
		'subject',
		true
	);
	if (assessed.calls.length) return { calls: assessed.calls, found };
	const wanted = options.assessment?.toLowerCase() ?? null;
	const assessments = [...assessed.answered.values()].flatMap((answer) =>
		rowsOf(answer.data).flatMap((row) => {
			const label = quoted(answer, row.objectLabel) ?? str(row.object) ?? '';
			if (!str(row.object) || (wanted && !label.toLowerCase().includes(wanted))) return [];
			return [{ key: row.object as string, label, due: str(row.from) ?? '' }];
		})
	);

	const submitted = hop(
		'submitted',
		assessments.map((assessment) => assessment.key),
		'subject',
		false
	);
	if (submitted.calls.length) return { calls: submitted.calls, found };
	const late = assessments.flatMap((assessment) =>
		rowsOf(submitted.answered.get(assessment.key)!.data).flatMap((row) => {
			const at = str(row.from);
			const days = at ? (Date.parse(at) - Date.parse(assessment.due)) / DAY : NaN;
			const counts =
				options.lateDays === null
					? days > 0
					: days > options.lateDays - 1 && days <= options.lateDays;
			return counts && str(row.object)
				? [
						{
							submission: row.object as string,
							assessment: assessment.label,
							due: assessment.due,
							at: at!,
							days: Math.ceil(days)
						}
					]
				: [];
		})
	);

	const penalised = hop(
		'penalised',
		late.map((entry) => entry.submission),
		'subject',
		false
	);
	if (penalised.calls.length) return { calls: penalised.calls, found };
	found.late = late.map((entry) => {
		const answer = penalised.answered.get(entry.submission)!;
		const row = rowsOf(answer.data)[0];
		const quote = row ? quoted(answer, row.quote) : null;
		return {
			assessment: entry.assessment,
			due: entry.due,
			at: entry.at,
			days: entry.days,
			penalty: row ? str(row.object) : null,
			amount:
				/\d+(?:\.\d+)?%/.exec(quote ?? (row ? quoted(answer, row.value) : null) ?? '')?.[0] ?? null
		};
	});

	const penalties = found.late.flatMap((entry) => (entry.penalty ? [entry.penalty] : []));
	const challenged = hop('challenges', penalties, 'object', false);
	if (challenged.calls.length) return { calls: challenged.calls, found };
	found.challenges = penalties.flatMap((penalty) =>
		rowsOf(challenged.answered.get(penalty)!.data).flatMap((row) => {
			const item = str((row.source as Json | undefined)?.item);
			return item && str(row.subject)
				? [{ penalty, key: row.subject as string, item, at: str(row.from) ?? '' }]
				: [];
		})
	);

	const first = found.challenges[0];
	if (!first) return { calls: null, found };
	found.cause =
		turn.answers.find((answer) => answer.name === 'cause' && answer.args.item === first.item) ??
		null;
	if (!found.cause) return { calls: [{ name: 'cause', args: { item: first.item } }], found };
	return { calls: null, found };
}

/** The forum an answer's read rows point at, by its label (a quote, rule 5d) or its key. */
function forumOf(answer: Answered | null | undefined, key = 'reads'): string | null {
	const row = answer ? rowsOf(answer.data, key)[0] : undefined;
	if (!answer || !row) return null;
	return `${quoted(answer, row.forumLabel) ?? str(row.forum)} (the thread ${str(row.thread)}, read at version ${row.version})`;
}

function chainText(turn: Turn, found: Found, forum: string | null): string {
	const parts: string[] = [];
	if (found.courses.length) {
		parts.push(
			`You were enrolled in ${found.courses.map((course) => course.label).join(' and ')}.`
		);
	} else {
		parts.push('I found no enrolments for that time in what I remember.');
	}
	for (const entry of found.late) {
		const challenge = found.challenges.find((item) => item.penalty === entry.penalty);
		parts.push(
			`${entry.assessment} was due ${day(entry.due)} and submitted ${day(entry.at)}, ${entry.days} day${entry.days === 1 ? '' : 's'} late` +
				(entry.amount ? `, with a ${entry.amount} late penalty` : '') +
				(challenge ? `; the penalty is being challenged (item ${challenge.item}).` : '.')
		);
	}
	if (forum) parts.push(`The challenge was based on ${forum}.`);
	return parts.join(' ') + currency(turn);
}

/** Acceptance question 1. */
function question(turn: Turn): Step {
	const month =
		/\bin (january|february|march|april|may|june|july|august|september|october|november|december)\b/i.exec(
			turn.root
		)?.[1] ?? 'july';
	const late = /(\d+) days? late/i.exec(turn.root)?.[1];
	const { calls, found } = chain(turn, {
		window: monthWindow(turn, month),
		lateDays: late ? Number(late) : null,
		assessment: null
	});
	const next = calls && turn.free ? within(turn, calls) : [];
	if (next.length) return { text: 'Looking that up.', calls: next };
	return { text: chainText(turn, found, forumOf(found.cause)) };
}

/**
 * "Which forum was my … challenge …?": the chain to the challenge (to the course the question names,
 * which keeps it inside the turn's look-ups), then its cause (tier 1); else the course's forums and
 * the reads in them before the challenge (tier 2, forum first); else their listings and the thread
 * about the outage (never read). When the chain finds no challenge, the newest unremembered items.
 */
function whichForumWas(turn: Turn): Step {
	const lookUp = (text: string, calls: NonNullable<Step['calls']>): Step | null => {
		const next = turn.free ? within(turn, calls) : [];
		return next.length ? { text, calls: next } : null;
	};
	const name = /\b(assignment \d+|exam|quiz \d+)\b/i.exec(turn.root)?.[1] ?? null;
	const code = /\b([a-z]{4}\d{4})\b/i.exec(turn.root)?.[1] ?? null;
	const month =
		/\bin (january|february|march|april|may|june|july|august|september|october|november|december)\b/i.exec(
			turn.root
		)?.[1];
	const walked = chain(turn, {
		window: month ? monthWindow(turn, month) : recentWindow(turn),
		lateDays: null,
		assessment: name,
		course: code ? `course:${code.toLowerCase()}` : null
	});
	if (walked.calls) {
		return (
			lookUp('Looking for your challenge.', walked.calls) ?? {
				text: chainText(turn, walked.found, null)
			}
		);
	}
	const found = walked.found;
	let item: string | null = found.challenges[0]?.item ?? null;

	if (!item) {
		// Not in memory yet: the newest unremembered item that is a challenge, the agent's own first.
		const tail = turn.answers.find((answer) => answer.name === 'tail');
		if (!tail) {
			return (
				lookUp('Looking for your challenge.', [{ name: 'tail', args: { terms: ['penalty'] } }]) ?? {
					text: "I couldn't look that up in this turn."
				}
			);
		}
		const rows = rowsOf(tail.data).reverse();
		const challenge =
			rows.find((row) => row.kind === 'action') ??
			rows.find((row) => /waive|challeng|appeal/i.test(quoted(tail, row.text) ?? ''));
		item = challenge ? str(challenge.item) : null;
	}
	if (!item) return { text: `I found no challenge in what I remember.${currency(turn)}` };

	const cause = turn.answers.find((answer) => answer.name === 'cause' && answer.args.item === item);
	if (!cause) {
		return (
			lookUp('Finding what it was based on.', [{ name: 'cause', args: { item } }]) ?? {
				text: "I couldn't finish looking this up in one turn."
			}
		);
	}
	const cited = forumOf(cause);
	if (cited) return { text: `It was based on ${cited}.` };

	// Tier 2, forum first: the course's forums, then the reads in them before the challenge.
	const course = found.courses[0]?.key ?? null;
	const forums = turn.answers.find(
		(answer) => answer.name === 'claims' && answer.args.predicate === 'has-forum'
	);
	if (!forums && course) {
		const step = lookUp('Looking through the course forums.', [
			{ name: 'claims', args: { subject: course, predicate: 'has-forum' } }
		]);
		if (step) return step;
	}
	const places = forums
		? rowsOf(forums.data).flatMap((row) => (str(row.object) ? [row.object as string] : []))
		: [];
	const reads = turn.answers.find((answer) => answer.name === 'reads');
	const at = Date.parse(found.challenges[0]?.at ?? '') || todayOf(turn).getTime();
	if (!reads && places.length) {
		const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
		const step = lookUp('Checking the threads you read there.', [
			{ name: 'reads', args: { places, from: iso(at - 45 * DAY), to: iso(at + DAY) } }
		]);
		if (step) return step;
	}
	const tier2 = reads ? forumOf(reads, 'rows') : null;
	if (tier2) return { text: `It was based on ${tier2}.` };

	// Never read: each forum's listing, then the thread about the outage.
	const listings = turn.answers.filter(
		(answer) => answer.name === 'read_thread' && Array.isArray(answer.data.threads)
	);
	const unlisted = places.filter(
		(place) => !listings.some((answer) => answer.args.place === place)
	);
	if (unlisted.length) {
		const step = lookUp(
			'Looking through the course forums.',
			unlisted.map((place) => ({ name: 'read_thread', args: { place } }))
		);
		if (step) return step;
	}
	for (const listing of listings) {
		const thread = rowsOf(listing.data, 'threads').find((row) =>
			/down|outage|submission/i.test(quoted(listing, row.title) ?? '')
		);
		if (!thread) continue;
		const read = turn.answers.find(
			(answer) => answer.name === 'read_thread' && answer.args.thread === thread.id
		);
		if (read)
			return {
				text: `It was based on ${quoted(read, read.data.forumLabel) ?? str(read.data.forum)} (the thread "${quoted(listing, thread.title)}").`
			};
		const step = lookUp('Reading the thread.', [
			{ name: 'read_thread', args: { place: listing.args.place, thread: thread.id } }
		]);
		if (step) return step;
	}
	return { text: `I couldn't find which forum it was based on.${currency(turn)}` };
}

/** "… challenges in <Month>": the tail first (the newest arrivals), else the chain. */
function challengesInMonth(turn: Turn, month: string): Step {
	const tail = turn.answers.find((answer) => answer.name === 'tail');
	if (!tail) {
		if (!turn.free) return { text: "I couldn't look that up in this turn." };
		return {
			text: 'Checking what arrived recently.',
			calls: within(turn, [{ name: 'tail', args: { terms: ['penalty'] } }])
		};
	}
	const recent = rowsOf(tail.data).flatMap((row) => {
		const text = quoted(tail, row.text);
		return text && /waive|challeng|appeal/i.test(text) ? [`${day(row.at)}: "${text}"`] : [];
	});
	if (recent.length) {
		const asOf = day(tail.data.asOf);
		return {
			text: `I found ${recent.length === 1 ? 'a challenge' : 'challenges'} in items not yet processed (remembered up to ${asOf ?? 'nothing yet'}):\n${recent.map((line) => `- ${line}`).join('\n')}`
		};
	}
	const { calls, found } = chain(turn, {
		window: monthWindow(turn, month),
		lateDays: null,
		assessment: null
	});
	const next = calls && turn.free ? within(turn, calls) : [];
	if (next.length) return { text: 'Looking that up.', calls: next };
	return { text: chainText(turn, found, null) };
}

const predicates = [
	'has-assessment',
	'has-forum',
	'enrolled-in',
	'submitted',
	'penalised',
	'challenges',
	'amount'
];

/** "Look up everything about X, one fact at a time": one call a step until the look-ups run out. */
function everythingAbout(turn: Turn, name: string): Step {
	const resolved = turn.answers.find((answer) => answer.name === 'resolve');
	const facts = turn.answers.filter((answer) => answer.name === 'claims');
	const said = () => {
		const rows = facts.reduce((sum, answer) => sum + rowsOf(answer.data).length, 0);
		const refused = facts.filter((answer) => errorOf(answer)).length;
		return `I looked up ${facts.length} kinds of fact about ${name} and found ${rows}.${refused ? ` ${refused} look-up${refused === 1 ? ' was' : 's were'} refused.` : ''}${currency(turn)}`;
	};
	if (!turn.free || errorOf(turn.answers.at(-1)) === 'limit_reached') return { text: said() };
	if (!resolved)
		return { text: `Looking up ${name}.`, calls: [{ name: 'resolve', args: { name } }] };
	const key = str(rowsOf(resolved.data)[0]?.key);
	if (!key) return { text: `I don't remember anything called ${name}.` };
	const predicate = predicates[facts.length % predicates.length];
	return {
		text: `Looking up ${predicate} for ${name}.`,
		calls: [{ name: 'claims', args: { subject: key, predicate } }]
	};
}

function stepOf(turn: Turn): Step | null {
	const said = turn.root;
	const forum = createForum.exec(said);
	if (forum) {
		const visibility = forum[1]?.trim().toLowerCase() === 'public' ? 'public' : 'organisation';
		const title = forum[2].trim();
		return action(turn, 'create_forum', { title, visibility }, `Creating the forum ${title}.`);
	}
	const posting = post.exec(said);
	if (posting) {
		const place = posting[2].trim();
		return action(turn, 'post', { place, body: posting[1] }, `Posting in ${place}.`);
	}
	// The rest look things up: only when the turn offers it (never a hook's turn).
	if (!turn.offered.has('claims')) return null;
	const reading = readThenPost.exec(said);
	if (reading) return readThread(turn, reading);
	if (question1.test(said)) return question(turn);
	if (whichForum.test(said)) return whichForumWas(turn);
	const month = challengesIn.exec(said);
	if (month) return challengesInMonth(turn, month[1]);
	const about = everything.exec(said);
	if (about) return everythingAbout(turn, about[1].trim());
	return null;
}

export const scriptedPlanner: Scripted = (request) => {
	if (!request.tools?.length) return rehearse(request);
	const turn = turnOf(request);
	const step = stepOf(turn);
	if (!step) return rehearse(request);
	const calls = turn.free ? (step.calls ?? []) : [];
	return {
		text: step.text,
		...(calls.length
			? {
					toolCalls: calls.map((call, index) => ({
						id: `call-${turn.steps + 1}-${index + 1}`,
						name: call.name,
						arguments: JSON.stringify(call.args)
					}))
				}
			: {})
	};
};
