import { Miniflare } from 'miniflare';
import { describe, expect, it } from 'vitest';

import { rehearsalModels as models } from '$lib/modules/thinking/adapters/in-memory/rehearsal-models';

import workerScript from './recall-spike.worker.js?raw';

declare module 'vitest' {
	interface TaskMeta {
		recall?: unknown;
	}
}

// Recall spike (features/agents/recall/docs/plan.md). Seeds a synthetic agent home of N items over
// three years, and a shared forum index of N/2 posts, each in a SQLite-backed Durable Object in
// Miniflare (workerd), then runs both acceptance questions twice: as the designed recall sequence
// (claims with validity, typed edges, read pointers, the cause chain) and as today's keyword search.
// Every step reports the cursor's rowsRead (what Durable Objects bill), EXPLAIN QUERY PLAN, and wall
// time inside the object. It touches no production code.
//
// Sizes: RECALL_SPIKE_SIZES (default "10000,100000"). Any size of 1,000,000 or more also needs
// RECALL_SPIKE_LARGE=1. Each size's full results are attached to its test as `meta.recall`, so
// `--reporter=json --outputFile=<path>` writes them as JSON.

const sizes = (process.env.RECALL_SPIKE_SIZES ?? '10000,100000')
	.split(',')
	.map((size) => Number(size.trim()))
	.filter((size) => size > 0);
const large = process.env.RECALL_SPIKE_LARGE === '1';

const julyFrom = Date.UTC(2026, 6, 1);
const julyTo = Date.UTC(2026, 7, 1);
const answerForum = 'place:f0a';

/** What today's model would search, in order, and which planted items each search must surface. */
const naiveSearches = [
	{ q: 'enrolled', why: 'which courses', tags: ['enrol:7:0', 'enrol:7:1', 'enrol:7:2'] },
	{
		q: 'COMP2041 July',
		why: 'July assessments',
		tags: ['notice:7:0:2', 'extend:7:0:2', 'notice:7:0:3']
	},
	{ q: 'COMP2521 July', why: 'July assessments', tags: ['notice:7:1:2', 'notice:7:1:3'] },
	{ q: 'COMP3311 July', why: 'July assessments (none: dropped)', tags: [] },
	{
		q: 'COMP2041 Assignment 2',
		why: 'submitted, penalised',
		tags: ['submit:7:0:2', 'penalty:7:0:2']
	},
	{ q: 'COMP2041 Assignment 3', why: 'submitted, penalised', tags: ['submit:7:0:3'] },
	{
		q: 'COMP2521 Assignment 2',
		why: 'submitted, penalised',
		tags: ['submit:7:1:2', 'penalty:7:1:2']
	},
	{
		q: 'COMP2521 Assignment 3',
		why: 'submitted, penalised',
		tags: ['submit:7:1:3', 'penalty:7:1:3']
	},
	{ q: 'challenge late penalty', why: 'which was challenged', tags: ['ask'] },
	{ q: 'waive late penalty COMP2041', why: 'the challenge itself', tags: ['challenge'] }
];

type Step = {
	name: string;
	calls: number;
	rowsRead: number;
	rowsWritten: number;
	ms: number;
	returned: number;
	bytes: number;
	sql: string;
	plan: string[];
};
type Total = { calls: number; rowsRead: number; ms: number; bytes: number };

async function call<T>(mf: Miniflare, path: string, body: Record<string, unknown>): Promise<T> {
	// Seeding ops are idempotent in the worker, and the rest read, so a dropped keep-alive socket
	// (an intermittent ECONNRESET between undici and workerd) is retried.
	for (let attempt = 1; ; attempt++) {
		try {
			const response = await mf.dispatchFetch(`http://spike/${path}`, {
				method: 'POST',
				body: JSON.stringify(body)
			});
			const text = await response.text();
			if (!response.ok) throw new Error(`${path} ${String(body.op)}: ${text}`);
			return JSON.parse(text) as T;
		} catch (error) {
			if (attempt >= 3 || !(error instanceof TypeError)) throw error;
		}
	}
}

/** The cheapest model's cost to extract one item, in micro-USD (prices copied from the provider's list). */
function extractionCost(inputBytes: number, outputBytes: number) {
	// The repo's own token estimate (thinking/adapters/in-memory/model-gateway.ts): 4 characters a token.
	const tokens = (bytes: number) => Math.ceil(bytes / 4);
	// Design parameters, not measurements: a 1,500-token cached instruction and a 300-token list of
	// known entities per call, 20 items per call.
	const instruction = 1500;
	const context = 300;
	const batch = 20;
	return models
		.map((model) => {
			const p = model.pricing;
			const micro =
				(instruction * p.cachedInput) / 1e6 / batch +
				((context / batch + tokens(inputBytes)) * p.input) / 1e6 +
				(tokens(outputBytes) * p.output) / 1e6;
			return { model: model.id, microUsd: micro };
		})
		.sort((a, b) => a.microUsd - b.microUsd);
}

const results: Record<number, unknown> = {};

describe('recall spike', () => {
	for (const size of sizes) {
		const gated = size >= 1_000_000 && !large;
		it.skipIf(gated)(
			`answers both questions with bounded reads at ${size.toLocaleString('en')} items`,
			async ({ task }) => {
				const mf = new Miniflare({
					compatibilityDate: '2026-07-10',
					modules: true,
					script: workerScript,
					durableObjects: {
						HOME: { className: 'RecallHome', useSQLite: true },
						WORLD: { className: 'RecallWorld', useSQLite: true }
					}
				});
				try {
					const home = `home/h${size}`;
					const world = `world/w${size}`;
					const seeded = performance.now();
					const init = await call<{ noise: number }>(mf, home, { op: 'init', size });
					const chunk = 50_000;
					for (let from = 0; from < init.noise; from += chunk) {
						await call(mf, home, { op: 'seedItems', from, to: Math.min(init.noise, from + chunk) });
					}
					await call(mf, home, { op: 'seedReads', count: Math.round(size / 20) });
					const homeStats = await call<{ counts: Record<string, number>; bytes: number }>(
						mf,
						home,
						{
							op: 'finish'
						}
					);
					const posts = Math.round(size / 2);
					await call(mf, world, { op: 'init' });
					for (let from = 0; from < posts; from += 100_000) {
						await call(mf, world, {
							op: 'seedPosts',
							from,
							to: Math.min(posts, from + 100_000),
							count: posts
						});
					}
					const worldStats = await call<{ posts: number; busiest: unknown; bytes: number }>(
						mf,
						world,
						{
							op: 'finish'
						}
					);
					const seedMs = performance.now() - seeded;

					// Designed recall, three runs: the first is cold-ish, the median of the rest is reported.
					const lag = Math.max(1, Math.round(size / 1095));
					type Recall = {
						courses: string[];
						late3: string[];
						challenges: string[];
						tailHits: number;
						answers: {
							forums: string[];
							tier1: string[];
							tier2ForumFirst: string[];
							tier2TopicFirst: string[];
							tier2Candidates: number;
							window: [number, number];
							forumIds: string[];
						}[];
						steps: Step[];
						total: Total;
					};
					const runs: Recall[] = [];
					for (let run = 0; run < 3; run++) {
						runs.push(await call<Recall>(mf, home, { op: 'recall', julyFrom, julyTo, lag }));
					}
					const designed = runs[2];
					const answer = designed.answers[0];

					const tier3Runs = [];
					for (let run = 0; run < 3; run++) {
						tier3Runs.push(
							await call<{
								hits: { place: string; thread: string }[];
								steps: Step[];
								total: Total;
							}>(mf, world, {
								op: 'search',
								forums: answer.forumIds,
								terms: 'submission AND down AND waiv*',
								from: answer.window[0],
								to: answer.window[1]
							})
						);
					}
					const tier3 = tier3Runs[2];

					const naive = await call<{
						results: {
							q: string;
							matches: number;
							pages: number;
							relevant: number;
							found: number;
						}[];
						steps: Step[];
						total: Total;
					}>(mf, home, { op: 'naive', searches: naiveSearches });

					type Scan = { forumsOpened: number; hits: { place: string }[]; total: Total };
					const words = ['submission', 'down'];
					const scanEligible = await call<Scan>(mf, world, {
						op: 'scan',
						forums: answer.forumIds,
						from: answer.window[0],
						to: answer.window[1],
						words
					});
					const scanEligibleAllTime = await call<Scan>(mf, world, {
						op: 'scan',
						forums: answer.forumIds,
						from: 0,
						to: Date.UTC(2027, 0, 1),
						words
					});
					const allForums = await call<string[]>(mf, world, { op: 'forums' });
					const scanAll = await call<Scan>(mf, world, {
						op: 'scan',
						forums: allForums,
						from: answer.window[0],
						to: answer.window[1],
						words
					});

					const hubs = await call<{ steps: Step[] }>(mf, home, { op: 'hubs', julyFrom, julyTo });
					const writes = await call<{
						itemRows: number;
						itemBytes: number;
						bodyBytes: number;
						extraction: {
							rowsPerItem: number;
							byTable: Record<string, number>;
							claimsPerItem: number;
							mentionsPerItem: number;
							rowsPerClaim: number;
							rowsPerMention: number;
							bytesPerItem: number;
							outputBytesPerItem: number;
						};
						read: Record<string, number>;
						supersedeRows: number;
						newEntityRows: number;
					}>(mf, home, { op: 'writeCost', count: 2000 });

					// The same items stored as today's home stores them (item and FTS only), for bytes.
					const bareHome = `home/b${size}`;
					const bareInit = await call<{ noise: number }>(mf, bareHome, {
						op: 'init',
						size,
						bare: true
					});
					for (let from = 0; from < bareInit.noise; from += chunk) {
						await call(mf, bareHome, {
							op: 'seedItems',
							from,
							to: Math.min(bareInit.noise, from + chunk)
						});
					}
					const bare = await call<{ bytes: number }>(mf, bareHome, { op: 'finish' });

					const msOf = (steps: Step[]) => steps.reduce((sum, s) => sum + s.ms, 0);
					const q1Steps = designed.steps.filter((s) => /^[0-6] /.test(s.name));
					const q2Steps = designed.steps.filter((s) => /^(7|8|9|10|11)/.test(s.name));
					const sum = (steps: Step[]) => steps.reduce((total, s) => total + s.rowsRead, 0);
					const summary = {
						size,
						seedSeconds: Math.round(seedMs / 1000),
						home: homeStats,
						world: worldStats,
						lag,
						bytesPerItem: {
							full: homeStats.bytes / size,
							bare: bare.bytes / size,
							recall: (homeStats.bytes - bare.bytes) / size
						},
						designed: {
							q1RowsRead: sum(q1Steps),
							q1ClaimRowsRead: sum(q1Steps.filter((s) => /^[0-5] /.test(s.name))),
							q1TailRowsRead: sum(q1Steps.filter((s) => s.name.startsWith('6 '))),
							q1Ms: msOf(q1Steps),
							q1MsFirstRun: msOf(runs[0].steps.filter((s) => /^[0-6] /.test(s.name))),
							q1Calls: q1Steps.reduce((t, s) => t + s.calls, 0),
							q2RowsRead: sum(q2Steps),
							q2Ms: msOf(q2Steps),
							tier1RowsRead: sum(q2Steps.filter((s) => /^(8|9) /.test(s.name))),
							tier2RowsRead: {
								forumFirst: sum(q2Steps.filter((s) => s.name.startsWith('11a'))),
								topicFirst: sum(q2Steps.filter((s) => s.name.startsWith('11b'))),
								candidates: answer.tier2Candidates
							},
							tier3: { rowsRead: tier3.total.rowsRead, ms: tier3.total.ms, hits: tier3.hits },
							answers: designed.answers,
							courses: designed.courses,
							late3: designed.late3,
							challenges: designed.challenges,
							bytesReturned: designed.total.bytes
						},
						naive: {
							q1RowsRead: naive.total.rowsRead,
							q1Ms: naive.total.ms,
							q1Pages: naive.results.reduce((t, r) => t + r.pages, 0),
							q1BytesReturned: naive.total.bytes,
							searches: naive.results,
							q2EligibleWindow: {
								rowsRead: scanEligible.total.rowsRead,
								ms: scanEligible.total.ms,
								forums: scanEligible.forumsOpened,
								bytes: scanEligible.total.bytes
							},
							q2EligibleAllTime: {
								rowsRead: scanEligibleAllTime.total.rowsRead,
								ms: scanEligibleAllTime.total.ms,
								forums: scanEligibleAllTime.forumsOpened,
								bytes: scanEligibleAllTime.total.bytes
							},
							q2AllForumsWindow: {
								rowsRead: scanAll.total.rowsRead,
								ms: scanAll.total.ms,
								forums: scanAll.forumsOpened,
								bytes: scanAll.total.bytes
							}
						},
						hubs: hubs.steps.map((s) => ({
							name: s.name,
							rowsRead: s.rowsRead,
							ms: s.ms,
							plan: s.plan
						})),
						writes,
						extractionCost: extractionCost(writes.bodyBytes, writes.extraction.outputBytesPerItem),
						steps: designed.steps.map((s) => ({
							name: s.name,
							calls: s.calls,
							rowsRead: s.rowsRead,
							ms: Number(s.ms.toFixed(3)),
							returned: s.returned,
							plan: s.plan
						})),
						tier3Plan: tier3.steps[0]?.plan
					};
					results[size] = summary;
					task.meta.recall = summary;
					console.log(JSON.stringify(summary, null, 1));

					// The designed sequence finds the one planted answer, and all tiers agree on the forum.
					expect(designed.courses.sort()).toEqual(['course:comp2041', 'course:comp2521']);
					expect(designed.challenges).toEqual(['challenge:comp2041-2026t2-2']);
					expect(answer.forums).toContain(answerForum);
					expect(answer.tier1).toEqual([answerForum]);
					expect(answer.tier2ForumFirst[0]).toBe(answerForum);
					expect(answer.tier2TopicFirst[0]).toBe(answerForum);
					// Tier 3 returns a short list to read, not a verdict: the answer is on it.
					expect(tier3.hits.map((hit) => `place:${hit.place}`)).toContain(answerForum);
					expect(tier3.hits.length).toBeLessThanOrEqual(20);
					expect(scanEligible.hits.map((hit) => `place:${hit.place}`)).toContain(answerForum);
					// Bounded: the claim steps of question 1 read no more than a few hundred rows at any size.
					expect(summary.designed.q1ClaimRowsRead).toBeLessThan(500);
					// And tier 1 reads a handful.
					expect(summary.designed.tier1RowsRead).toBeLessThan(10);
				} finally {
					await mf.dispose();
				}
			},
			3_600_000
		);
	}

	it('fits the growth of rows read between the two largest sizes run', ({ task }) => {
		type Run = {
			size: number;
			designed: { q1ClaimRowsRead: number; q1TailRowsRead: number; q2RowsRead: number };
			naive: { q1RowsRead: number; q2EligibleAllTime: { rowsRead: number } };
		};
		const run = Object.values(results) as Run[];
		if (run.length < 2) {
			expect(run.length).toBeLessThan(2);
			return;
		}
		const [a, b] = run.slice(-2);
		const slope = (x: number, y: number) => Math.log(y / x) / Math.log(b.size / a.size);
		const fit = {
			between: [a.size, b.size],
			designedQ1Claims: slope(a.designed.q1ClaimRowsRead, b.designed.q1ClaimRowsRead),
			designedQ1Tail: slope(a.designed.q1TailRowsRead, b.designed.q1TailRowsRead),
			designedQ2: slope(a.designed.q2RowsRead, b.designed.q2RowsRead),
			naiveQ1: slope(a.naive.q1RowsRead, b.naive.q1RowsRead),
			naiveQ2AllTime: slope(a.naive.q2EligibleAllTime.rowsRead, b.naive.q2EligibleAllTime.rowsRead)
		};
		task.meta.recall = fit;
		console.log('growth exponents (rows read ∝ N^b)', JSON.stringify(fit));
		// The claim steps do not grow with history; today's keyword search does.
		expect(fit.designedQ1Claims).toBeLessThan(0.2);
		expect(fit.naiveQ1).toBeGreaterThan(0.8);
	});
});
