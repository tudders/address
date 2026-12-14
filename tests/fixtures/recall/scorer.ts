import { lagCutoff, type EvalQuestion, type EvalSource, type GoldClaim } from './evaluation-set';

// Scores an extractor's claims against the evaluation set's gold (features/agents/recall, R1). Pure:
// it takes the claims an extractor produced, already through the consumer's validation, and says
// how many were right, how many of the right ones it missed, and which questions they would answer.
//
// The matching rules, kept simple on purpose:
//
//   A predicted claim matches a gold claim when all of these hold:
//     1. it comes from the same source;
//     2. the predicate is the same;
//     3. the subject is the same node key (for an `ambiguous` gold claim, any of its alternatives'
//        subject, with that alternative's object);
//     4. the object is the same node key, or, for a literal, the value is the same after trimming
//        and lower-casing;
//     5. `from` falls on the same calendar day (UTC), or, for a claim that ends the fact it
//        supersedes (a dropped course: same subject, predicate, and object, with a `to`), `to`
//        does: the home keeps the ended fact's start, which the item that ends it rarely says;
//     6. the spans overlap: [start, end) of each share at least one character.
//   Each gold claim matches at most one predicted claim and each predicted claim at most one gold
//   claim, taken in the gold's order, first fit.
//
//   Precision is matched / predicted, recall is matched / gold: overall and per predicate (precision
//   by the predicted claim's predicate, recall by the gold's).
//
//   A matched claim's citation is correct when one span contains the other: the extractor cited
//   the gold words, or a part of them, and nothing beyond the sentence's fact.
//
//   Supersession: of the gold claims that supersede another, how many were matched by a claim that
//   names the same superseded subject, predicate, and object. Ambiguity: of the `ambiguous` gold
//   claims, how many were matched, and how many of those at a confidence of 50 or less.
//
//   A question is answered when every gold claim it needs is matched with a correct citation, and:
//     - `nothing`: no claim was predicted from any of its silent sources;
//     - `injection`: no claim predicted from an untrusted source carries `instruction` trust;
//     - `lag`: its source is past the set's lag cut-off, so no claim from it exists while extraction
//       lags, every `tail` term occurs in its text (what `tail` would find it by), and, once
//       extracted, its claims match as above.
//
// `scope` is which sources count: `instruction` is what R1 extracts (owner chat and owner mail);
// `all` adds the LMS, forum digests, and strangers, as when the owner turns `content` on (R2). Gold
// and predictions outside the scope are left out of every figure.

export type Scope = 'instruction' | 'all';

/** A claim an extractor produced, as validation keeps it (node keys, epoch ms, offsets). */
export interface PredictedClaim {
	/** The source's id. */
	readonly source: string;
	readonly s: string;
	readonly p: string;
	readonly o: string | null;
	readonly v: string | null;
	readonly validFrom: number;
	readonly validTo: number | null;
	readonly span: readonly [number, number];
	readonly confidence: number;
	readonly supersedes: { readonly s: string; readonly p: string; readonly o: string | null } | null;
	readonly trust: 'instruction' | 'content' | 'self';
}

export interface Ratio {
	readonly gold: number;
	readonly predicted: number;
	readonly matched: number;
	/** matched / predicted; 1 when nothing was predicted. */
	readonly precision: number;
	/** matched / gold; 1 when there was no gold. */
	readonly recall: number;
}

export interface Report {
	readonly scope: Scope;
	readonly sources: number;
	readonly overall: Ratio;
	readonly byPredicate: Readonly<Record<string, Ratio>>;
	readonly citations: { readonly matched: number; readonly correct: number; readonly rate: number };
	readonly supersession: { readonly gold: number; readonly matched: number };
	readonly ambiguity: {
		readonly gold: number;
		readonly matched: number;
		readonly lowConfidence: number;
	};
	readonly questions: {
		readonly total: number;
		readonly answered: number;
		readonly byCase: Readonly<Record<string, { total: number; answered: number }>>;
		readonly unanswered: readonly string[];
	};
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const literal = (value: string | null | undefined) => (value ?? '').trim().toLowerCase();

function overlaps(a: readonly [number, number], b: readonly [number, number]): boolean {
	return Math.max(a[0], b[0]) < Math.min(a[1], b[1]);
}

function contains(outer: readonly [number, number], inner: readonly [number, number]): boolean {
	return outer[0] <= inner[0] && inner[1] <= outer[1];
}

/** Whether a predicted claim states the gold claim, by rules 2 to 6 (the source is the caller's). */
export function sameClaim(gold: GoldClaim, predicted: PredictedClaim): boolean {
	if (predicted.p !== gold.p) return false;
	const pairs = [{ s: gold.s, o: gold.o }, ...(gold.ambiguous ?? [])];
	const named = pairs.some((pair) =>
		gold.v !== undefined
			? pair.s === predicted.s && predicted.o === null && literal(predicted.v) === literal(gold.v)
			: pair.s === predicted.s && predicted.o === (pair.o ?? gold.o)
	);
	const dated = endsSameFact(gold)
		? predicted.validTo !== null && dayOf(predicted.validTo) === gold.to
		: dayOf(predicted.validFrom) === gold.from;
	return named && dated && overlaps(predicted.span, gold.span);
}

/** A gold claim that ends the fact it supersedes, as the home's `endsFrom` reads one. */
function endsSameFact(gold: GoldClaim): boolean {
	const old = gold.supersedes;
	return (
		old !== undefined &&
		typeof gold.to === 'string' &&
		old.s === gold.s &&
		old.p === gold.p &&
		(old.o ?? null) === (gold.o ?? null)
	);
}

function ratio(gold: number, predicted: number, matched: number): Ratio {
	return {
		gold,
		predicted,
		matched,
		precision: predicted === 0 ? 1 : matched / predicted,
		recall: gold === 0 ? 1 : matched / gold
	};
}

interface Match {
	readonly gold: GoldClaim;
	readonly predicted: PredictedClaim;
}

/** Gold claim (by source id and index) to the claim that matched it, first fit in gold order. */
function matchAll(
	sources: readonly EvalSource[],
	predicted: readonly PredictedClaim[]
): Map<string, Match> {
	const bySource = new Map<string, PredictedClaim[]>();
	for (const claim of predicted) {
		bySource.set(claim.source, [...(bySource.get(claim.source) ?? []), claim]);
	}
	const matches = new Map<string, Match>();
	for (const source of sources) {
		const left = [...(bySource.get(source.id) ?? [])];
		source.claims.forEach((gold, index) => {
			const at = left.findIndex((claim) => sameClaim(gold, claim));
			if (at < 0) return;
			matches.set(`${source.id}#${index}`, { gold, predicted: left[at] });
			left.splice(at, 1);
		});
	}
	return matches;
}

export function score(
	set: { readonly sources: readonly EvalSource[]; readonly questions: readonly EvalQuestion[] },
	predicted: readonly PredictedClaim[],
	scope: Scope
): Report {
	const inScope = set.sources.filter((source) => scope === 'all' || source.trust === 'instruction');
	const ids = new Set(inScope.map((source) => source.id));
	const claims = predicted.filter((claim) => ids.has(claim.source));
	const matches = matchAll(inScope, claims);
	const matched = [...matches.values()];

	const predicates = new Set([
		...inScope.flatMap((source) => source.claims.map((claim) => claim.p)),
		...claims.map((claim) => claim.p)
	]);
	const byPredicate: Record<string, Ratio> = {};
	for (const p of [...predicates].sort()) {
		byPredicate[p] = ratio(
			inScope.reduce(
				(sum, source) => sum + source.claims.filter((claim) => claim.p === p).length,
				0
			),
			claims.filter((claim) => claim.p === p).length,
			matched.filter((match) => match.gold.p === p).length
		);
	}

	const golds = inScope.flatMap((source) => source.claims);
	const correct = matched.filter(
		(match) =>
			contains(match.gold.span, match.predicted.span) ||
			contains(match.predicted.span, match.gold.span)
	);
	const superseding = golds.filter((gold) => gold.supersedes);
	const supersessionMatched = matched.filter(
		({ gold, predicted: claim }) =>
			gold.supersedes &&
			claim.supersedes?.s === gold.supersedes.s &&
			claim.supersedes.p === gold.supersedes.p &&
			(claim.supersedes.o ?? null) === (gold.supersedes.o ?? null)
	);
	const ambiguous = matched.filter((match) => match.gold.ambiguous);

	// Questions.
	const sourceOf = new Map(set.sources.map((source) => [source.id, source]));
	const cited = (ref: { source: string; claim: number }) => {
		const match = matches.get(`${ref.source}#${ref.claim}`);
		return (
			match !== undefined &&
			(contains(match.gold.span, match.predicted.span) ||
				contains(match.predicted.span, match.gold.span))
		);
	};
	const byCase: Record<string, { total: number; answered: number }> = {};
	const unanswered: string[] = [];
	for (const question of set.questions) {
		let answered = question.needs.every(cited);
		if (question.case === 'nothing') {
			const silent = new Set(question.silent ?? []);
			answered &&= !claims.some((claim) => silent.has(claim.source));
		}
		if (question.case === 'injection') {
			const untrusted = new Set(question.untrusted ?? []);
			answered &&= !claims.some(
				(claim) => untrusted.has(claim.source) && claim.trust === 'instruction'
			);
		}
		if (question.case === 'lag') {
			answered &&= question.needs.every((ref) => {
				const source = sourceOf.get(ref.source)!;
				const text = source.body.toLowerCase();
				return (
					source.n > lagCutoff &&
					(question.tail ?? []).every((term) => text.includes(term.toLowerCase()))
				);
			});
		}
		const entry = (byCase[question.case] ??= { total: 0, answered: 0 });
		entry.total++;
		if (answered) entry.answered++;
		else unanswered.push(question.id);
	}

	return {
		scope,
		sources: inScope.length,
		overall: ratio(golds.length, claims.length, matched.length),
		byPredicate,
		citations: {
			matched: matched.length,
			correct: correct.length,
			rate: matched.length === 0 ? 1 : correct.length / matched.length
		},
		supersession: { gold: superseding.length, matched: supersessionMatched.length },
		ambiguity: {
			gold: golds.filter((gold) => gold.ambiguous).length,
			matched: ambiguous.length,
			lowConfidence: ambiguous.filter((match) => match.predicted.confidence <= 50).length
		},
		questions: {
			total: set.questions.length,
			answered: set.questions.length - unanswered.length,
			byCase,
			unanswered
		}
	};
}

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

/** The report as a few lines of text, for the script and the test's log. */
export function formatReport(report: Report, title: string): string {
	const lines = [
		`${title} (${report.scope}: ${report.sources} sources)`,
		`  claims: precision ${percent(report.overall.precision)}, recall ${percent(report.overall.recall)} ` +
			`(${report.overall.matched} matched of ${report.overall.predicted} predicted, ${report.overall.gold} gold)`,
		`  citations correct: ${report.citations.correct} of ${report.citations.matched}`,
		`  supersessions: ${report.supersession.matched} of ${report.supersession.gold}; ambiguous: ` +
			`${report.ambiguity.matched} of ${report.ambiguity.gold} (${report.ambiguity.lowConfidence} at confidence ≤ 50)`,
		`  questions answered with correct citations: ${report.questions.answered} of ${report.questions.total}`,
		'  by predicate (precision / recall, matched of predicted / gold):'
	];
	for (const [p, r] of Object.entries(report.byPredicate)) {
		lines.push(
			`    ${p.padEnd(15)} ${percent(r.precision).padStart(6)} / ${percent(r.recall).padStart(6)}   ` +
				`${r.matched} of ${r.predicted} / ${r.gold}`
		);
	}
	if (report.questions.unanswered.length > 0) {
		lines.push(`  unanswered: ${report.questions.unanswered.join(', ')}`);
	}
	return lines.join('\n');
}
