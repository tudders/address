// What a turn and an action cost, and what the gate decided (agents stage 6). Two streams in the
// Analytics Engine dataset `address_meters` (binding `METRICS`): `interaction`, one point per turn
// outcome and per completed action, and `security`, one point per gate decision. `index1` is the
// agent id. Blobs are short enums and opaque ids only: no names, no text, nothing a model wrote.
//
// A third stream, `report`, is written by each agent's thinking ledger, not here: the rows its
// alarm writes after a turn (the rollup's report, its own cleanup, and the alarms), which no turn's
// point can see (`thinking/adapters/cloudflare/ledger-reports.ts`, agents stage 9).
//
// A fourth, `live` (agents stage 8): one point per live-socket upgrade, opened or refused, written
// by the upgrade route. It carries the close code that ended the client's previous socket and how
// long it was without one, which is how a deploy that drops sockets shows up (stage 10's trigger).
//
// A fifth, `recall` (agents recall R1): one point per extraction batch the `address-extract`
// consumer finishes with, written, refused, or given up. Recall's rows are counted here and never on
// the turn's `interaction` point, so the turn's 31 and 40 do not move. R2 adds the kinds `backlog`,
// `tool` (one point per recall call a turn makes, with the tool as a sixth blob), and `read` (one
// per read pointer a turn writes), and the turn's loop on four more `interaction` doubles.
//
// Telemetry is fire-and-forget. Nothing is written to D1 or SQLite for it, and a meter that cannot
// write never fails the turn it measures. Without the binding (`bun run dev`, unit tests) the writer
// does nothing. Outside production every point is also printed as one `meter` log line, which is
// where the stage's measurement table is read from on preview.

/**
 * Workers Paid list prices, in micro-US-dollars per unit, for the platform-paid estimate. An
 * estimate until the weekly reconciliation against GraphQL billing (Neon §6.4) makes it true.
 */
export const platformPrices = {
	date: '2026-12-12',
	source: 'Cloudflare Workers Paid list prices (Durable Objects, Queues, D1 pricing pages)',
	/** Durable Object SQLite rows written: $1.00 per million. */
	sqliteRowWritten: 1,
	/** Durable Object requests: $0.15 per million. */
	durableObjectRequest: 0.15,
	/** Queue operations: $0.40 per million, per 64 KB. */
	queueOperation: 0.4,
	/** A message is written, read, and acknowledged. */
	queueOperationsPerMessage: 3,
	/** D1 rows written: $1.00 per million. */
	d1RowWritten: 1
} as const;

/** What one turn or action used on the platform, counted by the consumer. */
export interface PlatformUsage {
	/** Home and ledger rows written, combined. */
	readonly sqliteRowsWritten: number;
	readonly durableObjectRequests: number;
	/** Queue messages, each priced at `queueOperationsPerMessage` operations. */
	readonly queueMessages: number;
	readonly d1RowsWritten?: number;
	/**
	 * `AgentHome.stream` calls a watched turn made (agents stage 8): each is one more Durable Object
	 * request, at most 16 a turn. Counted here, not by the caller, so it cannot be left out.
	 */
	readonly liveCalls?: number;
}

/** Estimated platform-paid cost in micro-USD. Fractional: a turn costs a few micro-dollars. */
export function estimatePlatformCost(usage: PlatformUsage): number {
	const p = platformPrices;
	return (
		usage.sqliteRowsWritten * p.sqliteRowWritten +
		(usage.durableObjectRequests + (usage.liveCalls ?? 0)) * p.durableObjectRequest +
		usage.queueMessages * p.queueOperationsPerMessage * p.queueOperation +
		(usage.d1RowsWritten ?? 0) * p.d1RowWritten
	);
}

/** Which channel started the turn, in `Item.channel`'s own words (agents stage 7, decision 9). */
export type MeterChannel = 'chat' | 'email' | 'webhook';
export type MeterTool = 'create_forum' | 'post';

/** One per turn outcome (`phase: turn`), and one per completed action (`phase: action`). */
export interface InteractionPoint {
	readonly agentId: string;
	readonly channel: MeterChannel;
	readonly phase: 'turn' | 'action';
	readonly outcome: 'answered' | 'refused' | 'failed' | 'approval' | 'completed' | 'reused';
	/** A refusal or failure code (`no_key`, `budget_used`, an action reason), else null. */
	readonly refusal: string | null;
	readonly tainted: boolean;
	readonly tool: MeterTool | null;
	/** The catalogue's model id, never anything the model wrote. */
	readonly model: string | null;
	readonly messageId: string | null;
	readonly actionId: string | null;
	/** For `phase: action`, summed over the whole turn: the message's `homeRows`, then every call. */
	readonly homeRowsWritten: number;
	readonly ledgerRowsWritten: number;
	readonly homeBytes: number;
	readonly homeBytesDelta: number;
	readonly ledgerBytes: number;
	readonly modelAttempts: number;
	readonly queueAttempt: number;
	/** The thought's recorded cost when it ran on the agent's key, else 0. */
	readonly ownerPaidMicroUsd: number;
	/** From `estimatePlatformCost`. */
	readonly platformPaidMicroUsd: number;
	readonly latencyMs: number;
	/**
	 * `stream` calls this turn made to relay the reply to its watchers (agents stage 8): 0 when
	 * nobody watched. Counted as home requests in `platformPaidMicroUsd`. Beside `channel`, so live
	 * cost splits by chat, email, and webhook.
	 */
	readonly liveCalls: number;
	/**
	 * From when the home stored the turn's root (`TurnContext.message.receivedAt`, so the alarm and
	 * the Queue wait are in it) to the consumer's first `stream` call; null when there was none.
	 * Both are Cloudflare wall-clock times.
	 */
	readonly firstTokenMs: number | null;
	/**
	 * Recall R2 (workstream C appends them to the doubles, after `firstTokenMs`): the thought's model
	 * calls that answered, the recall calls the turn made (invalid ones included), the rows they
	 * read, and the read pointers it wrote. 0 for a turn with no loop.
	 */
	readonly steps: number;
	readonly recallCalls: number;
	readonly recallRowsRead: number;
	readonly reads: number;
}

export type SecurityGate =
	| 'allowed'
	| 'approval_requested'
	| 'blocked_tainted_policy'
	| 'blocked_content_root'
	/** A proposal outside the scope of the hook that started the turn (stage 7). */
	| 'blocked_outside_scope'
	| 'approval_granted'
	| 'approval_revoked'
	/** Reason `initiator_left`, `approver_lost`, or `hook_revoked`. */
	| 'authority_lost'
	/**
	 * An arrival turned away before anything was stored (stage 7). Reason `invalid_signature`,
	 * `stale_signature`, `hook_revoked`, `hook_not_found`, `conflict`, or `address_refused`.
	 */
	| 'arrival_refused'
	/** A delivery stored `refused`: its hook had started its turns for the day. */
	| 'hook_cap'
	/** A message already stored arrived again through another of the agent's addresses. */
	| 'second_path'
	/** …and its own evidence would have made it an instruction, but the item stays content. */
	| 'trust_not_upgraded';

/** Why an arrival was turned away, as `arrival_refused` reports it. */
export type ArrivalRefusal =
	| 'invalid_signature'
	| 'stale_signature'
	| 'hook_revoked'
	| 'hook_not_found'
	| 'conflict'
	| 'address_refused';

/** One per gate decision. */
export interface SecurityPoint {
	readonly agentId: string;
	readonly channel: MeterChannel;
	readonly gate: SecurityGate;
	readonly tool: MeterTool | null;
	readonly tainted: boolean;
	readonly reason: string | null;
	readonly actionId: string | null;
	/** Parts the screen flagged as suspect in this turn. */
	readonly suspectScreenings: number;
}

/** How a live-socket upgrade ended (agents stage 8). */
export type LiveOutcome =
	| 'opened'
	| 'refused_session'
	| 'refused_member'
	| 'refused_agent'
	| 'refused_cursor'
	| 'refused_too_many';

/**
 * One per upgrade of `GET /api/agents/<id>/live`, written by the route. No viewer id, no cursor,
 * no text: the agent, an enum, and three numbers.
 */
export interface LivePoint {
	readonly agentId: string;
	readonly outcome: LiveOutcome;
	/** The close code that ended the client's previous socket, as it reports it; null on a first open. */
	readonly resumeCode: number | null;
	/** How long the client was without a socket, as it reports it (capped at one day). */
	readonly gapMs: number | null;
	/** `message` frames sent inline after `ready`. */
	readonly catchUp: number;
}

/**
 * What recall did: extract a batch (R1); extract a backlog batch, answer a tool call, write a read
 * pointer (R2).
 */
export type RecallKind = 'extract' | 'backlog' | 'tool' | 'read';

/**
 * How an extraction batch ended. `extracted`: written back. `duplicate`: a redelivery the home had
 * already written. `empty`: nothing in the range to extract, or no home. `refused`: thinking said no
 * (no key, the day's budget spent, …), so nothing was written. `failed`: the last attempt's model
 * call failed or answered something unreadable, so nothing was written.
 */
export type RecallOutcome =
	| 'extracted'
	| 'duplicate'
	| 'empty'
	| 'refused'
	| 'failed'
	// Recall R2: a tool call answered, answered with `truncated`, invalid, past the 12-call limit,
	// or reading over `turnToolRules.rowsReadTrigger`; a read pointer written.
	| 'answered'
	| 'truncated'
	| 'invalid'
	| 'limit'
	| 'over_trigger'
	| 'written';

/**
 * One per extraction batch (models.md, "Meter points"). No item text, no claim, no node key, no
 * predicate: the agent, three enums, the catalogue's model id, and eight numbers.
 */
export interface RecallPoint {
	readonly agentId: string;
	readonly kind: RecallKind;
	readonly outcome: RecallOutcome;
	/** A refusal code (`no_key`, `budget_used`, `models_failed`, `unreadable`), else null. */
	readonly reason: string | null;
	/** The catalogue's model id, never anything the model wrote; null when no model answered. */
	readonly model: string | null;
	/** Items in the batch the policy extracts. */
	readonly items: number;
	readonly claims: number;
	/** Nodes seen for the first time. */
	readonly nodes: number;
	/** The write-back's rows, watermark included: recall's own rows, apart from the turn's. */
	readonly rowsWritten: number;
	readonly rowsRead: number;
	/** What the owner paid for the model call; 0 for a rehearsal or a call never made. */
	readonly microUsd: number;
	/** From the oldest item's arrival to the end of the batch. */
	readonly lagMs: number;
	/** Claims and nodes validation dropped. */
	readonly dropped: number;
	/**
	 * Recall R2: the tool, for kind `tool` (a blob after `model`, appended by workstream C); null
	 * otherwise. Never anything the model wrote: an unknown name is `unknown`.
	 */
	readonly tool: string | null;
}

export type MeterPoint =
	| ({ readonly stream: 'interaction' } & InteractionPoint)
	| ({ readonly stream: 'security' } & SecurityPoint)
	| ({ readonly stream: 'live' } & LivePoint)
	| ({ readonly stream: 'recall' } & RecallPoint);

export interface Meters {
	interaction(point: InteractionPoint): void;
	security(point: SecurityPoint): void;
	/** One per live-socket upgrade (agents stage 8). */
	live(point: LivePoint): void;
	/** One per extraction batch (agents recall R1). */
	recall(point: RecallPoint): void;
}

/**
 * The `security` point for an arrival decision (stage 7): written by the routes that take mail and
 * webhooks, before any turn exists, so it names no tool and no action. Never a body, a subject, an
 * address, a `webhook-id`, or a secret: only the agent, the channel, and a reason code.
 */
export function arrivalPoint(
	agentId: string,
	channel: Exclude<MeterChannel, 'chat'>,
	gate: Extract<
		SecurityGate,
		'arrival_refused' | 'hook_cap' | 'second_path' | 'trust_not_upgraded'
	>,
	reason: ArrivalRefusal | null = null
): SecurityPoint {
	return {
		agentId,
		channel,
		gate,
		tool: null,
		tainted: false,
		reason,
		actionId: null,
		suspectScreenings: 0
	};
}

/** The parts of `Env` the meters read. `METRICS` is absent under `bun run dev` and in tests. */
export interface MeterEnv {
	readonly METRICS?: AnalyticsEngineDataset;
	readonly APP_ENV?: string;
}

const knownTools: readonly string[] = ['create_forum', 'post'] satisfies readonly MeterTool[];

const liveOutcomes: readonly string[] = [
	'opened',
	'refused_session',
	'refused_member',
	'refused_agent',
	'refused_cursor',
	'refused_too_many'
] satisfies readonly LiveOutcome[];

const recallKinds: readonly string[] = [
	'extract',
	'backlog',
	'tool',
	'read'
] satisfies readonly RecallKind[];

const recallOutcomes: readonly string[] = [
	'extracted',
	'duplicate',
	'empty',
	'refused',
	'failed',
	'answered',
	'truncated',
	'invalid',
	'limit',
	'over_trigger',
	'written'
] satisfies readonly RecallOutcome[];

/**
 * Only the reasons the consumers give: an extraction's refusal, or a tool call's error (recall R2).
 * Anything else is `unknown`, so no text reaches a blob.
 */
const recallReasons: readonly string[] = [
	'no_model',
	'no_key',
	'key_rejected',
	'budget_used',
	'too_long',
	'screened',
	'models_failed',
	'ledger_unavailable',
	'unreadable',
	'unknown_tool',
	'invalid_arguments',
	'limit_reached',
	'not_found',
	'not_allowed',
	'recall_off'
];

/** The turn's tools a `tool` point may name (recall R2): the recall tools and `read_thread`. */
const recallTools: readonly string[] = [
	'resolve',
	'claims',
	'reads',
	'cause',
	'tail',
	'read_thread'
];

/** A tool name from anywhere but the catalogue becomes `unknown`: blobs never carry model text. */
function toolBlob(tool: string | null, known: readonly string[] = knownTools): string {
	if (tool === null) return '';
	return known.includes(tool) ? tool : 'unknown';
}

/** The Analytics Engine row for a point, in the column order `models.md` fixes. */
export function dataPointOf(point: MeterPoint): AnalyticsEngineDataPoint {
	const flag = (value: boolean) => (value ? '1' : '0');
	if (point.stream === 'interaction') {
		return {
			indexes: [point.agentId],
			blobs: [
				'interaction',
				point.channel,
				point.phase,
				point.outcome,
				point.refusal ?? '',
				flag(point.tainted),
				toolBlob(point.tool),
				point.model ?? '',
				point.messageId ?? '',
				point.actionId ?? ''
			],
			doubles: [
				point.homeRowsWritten,
				point.ledgerRowsWritten,
				point.homeBytes,
				point.homeBytesDelta,
				point.ledgerBytes,
				point.modelAttempts,
				point.queueAttempt,
				point.ownerPaidMicroUsd,
				point.platformPaidMicroUsd,
				point.latencyMs,
				// Stage 8, appended so stage 6's columns keep their numbers. Analytics Engine has no
				// null: `firstTokenMs` is 0 exactly when `liveCalls` is 0.
				point.liveCalls,
				point.firstTokenMs ?? 0,
				// Recall R2, appended after stage 8's: the loop's model calls, its recall calls, the
				// rows they read, and the read pointers it wrote. 0 for a turn that never thought.
				point.steps,
				point.recallCalls,
				point.recallRowsRead,
				point.reads
			]
		};
	}
	if (point.stream === 'recall') {
		const known = (value: string, list: readonly string[]) =>
			list.includes(value) ? value : 'unknown';
		return {
			indexes: [point.agentId],
			blobs: [
				'recall',
				known(point.kind, recallKinds),
				known(point.outcome, recallOutcomes),
				point.reason === null ? '' : known(point.reason, recallReasons),
				point.model ?? '',
				// Recall R2: the tool a `tool` point answered; empty for every other kind.
				toolBlob(point.tool, recallTools)
			],
			doubles: [
				point.items,
				point.claims,
				point.nodes,
				point.rowsWritten,
				point.rowsRead,
				point.microUsd,
				point.lagMs,
				point.dropped
			]
		};
	}
	if (point.stream === 'live') {
		return {
			indexes: [point.agentId],
			blobs: ['live', liveOutcomes.includes(point.outcome) ? point.outcome : 'unknown'],
			// 0 stands for "none reported": no close code is 0, and a first open has no gap.
			doubles: [point.resumeCode ?? 0, point.gapMs ?? 0, point.catchUp]
		};
	}
	return {
		indexes: [point.agentId],
		blobs: [
			'security',
			point.channel,
			point.gate,
			toolBlob(point.tool),
			flag(point.tainted),
			point.reason ?? '',
			point.actionId ?? ''
		],
		doubles: [1, point.suspectScreenings]
	};
}

export function metersFor(env: MeterEnv): Meters {
	const dataset = env.METRICS;
	const log = env.APP_ENV !== 'production';
	const write = (point: MeterPoint) => {
		if (log) console.info('meter', JSON.stringify(point));
		if (!dataset) return;
		try {
			dataset.writeDataPoint(dataPointOf(point));
		} catch (cause) {
			// Never fail a turn over its telemetry.
			console.error('meters: could not write a point', cause);
		}
	};
	return {
		interaction: (point) => write({ stream: 'interaction', ...point }),
		security: (point) => write({ stream: 'security', ...point }),
		live: (point) => write({ stream: 'live', ...point }),
		recall: (point) => write({ stream: 'recall', ...point })
	};
}
