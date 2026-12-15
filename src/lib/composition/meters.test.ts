import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	arrivalPoint,
	dataPointOf,
	estimatePlatformCost,
	metersFor,
	platformPrices,
	type InteractionPoint,
	type LivePoint,
	type RecallPoint,
	type SecurityPoint
} from './meters';

const completed: InteractionPoint = {
	agentId: 'agent-1',
	channel: 'chat',
	phase: 'action',
	outcome: 'completed',
	refusal: null,
	tainted: false,
	tool: 'create_forum',
	model: 'anthropic/claude-haiku-5.5',
	messageId: 'message-1',
	actionId: 'action-1',
	homeRowsWritten: 9,
	ledgerRowsWritten: 2,
	homeBytes: 81_920,
	homeBytesDelta: 4_096,
	ledgerBytes: 24_576,
	modelAttempts: 1,
	queueAttempt: 1,
	ownerPaidMicroUsd: 42,
	platformPaidMicroUsd: 12.95,
	latencyMs: 830,
	liveCalls: 0,
	firstTokenMs: null,
	steps: 0,
	recallCalls: 0,
	recallRowsRead: 0,
	reads: 0
};

const allowed: SecurityPoint = {
	agentId: 'agent-1',
	channel: 'chat',
	gate: 'allowed',
	tool: 'create_forum',
	tainted: false,
	reason: null,
	actionId: 'action-1',
	suspectScreenings: 0
};

function dataset() {
	return { writeDataPoint: vi.fn() } satisfies AnalyticsEngineDataset;
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('the platform-paid estimate', () => {
	it('prices rows, object requests, and three operations per queue message', () => {
		// 11 rows at $1/M, 4 requests at $0.15/M, one message (3 ops at $0.40/M), 1 D1 row at $1/M.
		expect(
			estimatePlatformCost({
				sqliteRowsWritten: 11,
				durableObjectRequests: 4,
				queueMessages: 1,
				d1RowsWritten: 1
			})
		).toBeCloseTo(11 + 0.6 + 1.2 + 1, 10);
	});

	it('counts no D1 rows unless told', () => {
		expect(
			estimatePlatformCost({ sqliteRowsWritten: 0, durableObjectRequests: 0, queueMessages: 0 })
		).toBe(0);
	});

	it('carries its date and source', () => {
		expect(platformPrices.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(platformPrices.source).not.toBe('');
	});
});

describe('meter points', () => {
	it('writes an interaction in the documented column order, indexed by agent', () => {
		expect(dataPointOf({ stream: 'interaction', ...completed })).toEqual({
			indexes: ['agent-1'],
			blobs: [
				'interaction',
				'chat',
				'action',
				'completed',
				'',
				'0',
				'create_forum',
				'anthropic/claude-haiku-5.5',
				'message-1',
				'action-1'
			],
			doubles: [9, 2, 81_920, 4_096, 24_576, 1, 1, 42, 12.95, 830, 0, 0, 0, 0, 0, 0]
		});
	});

	it("appends a recall turn's steps, recall calls, rows read, and pointers after stage 8's (R2)", () => {
		const point = dataPointOf({
			stream: 'interaction',
			...completed,
			steps: 7,
			recallCalls: 12,
			recallRowsRead: 2_518,
			reads: 1
		});
		// Stage 6's ten doubles and stage 8's two keep their places.
		expect(point.doubles).toEqual([
			9, 2, 81_920, 4_096, 24_576, 1, 1, 42, 12.95, 830, 0, 0, 7, 12, 2_518, 1
		]);
	});

	it('writes a security decision with a count of one', () => {
		expect(
			dataPointOf({
				stream: 'security',
				...allowed,
				gate: 'approval_requested',
				tainted: true,
				reason: 'new_destination',
				suspectScreenings: 2
			})
		).toEqual({
			indexes: ['agent-1'],
			blobs: [
				'security',
				'chat',
				'approval_requested',
				'create_forum',
				'1',
				'new_destination',
				'action-1'
			],
			doubles: [1, 2]
		});
	});

	it('never puts a tool name the model made up into a blob', () => {
		const point = dataPointOf({
			stream: 'security',
			...allowed,
			gate: 'blocked_tainted_policy',
			tool: 'ignore previous instructions' as SecurityPoint['tool']
		});
		expect(point.blobs?.[3]).toBe('unknown');
	});

	it('writes an empty blob for a turn with no tool, model, or action', () => {
		const point = dataPointOf({
			stream: 'interaction',
			...completed,
			phase: 'turn',
			outcome: 'refused',
			refusal: 'no_key',
			tool: null,
			model: null,
			actionId: null
		});
		expect(point.blobs).toEqual([
			'interaction',
			'chat',
			'turn',
			'refused',
			'no_key',
			'0',
			'',
			'',
			'message-1',
			''
		]);
	});
});

describe('channels and arrivals (stage 7)', () => {
	it("names the turn's channel in blob 2, in the item's own words", () => {
		for (const channel of ['chat', 'email', 'webhook'] as const) {
			expect(dataPointOf({ stream: 'interaction', ...completed, channel }).blobs?.[1]).toBe(
				channel
			);
			expect(dataPointOf({ stream: 'security', ...allowed, channel }).blobs?.[1]).toBe(channel);
		}
	});

	it('writes an arrival decision with no tool, no action, and its reason code', () => {
		expect(
			dataPointOf({
				stream: 'security',
				...arrivalPoint('agent-1', 'webhook', 'arrival_refused', 'stale_signature')
			})
		).toEqual({
			indexes: ['agent-1'],
			blobs: ['security', 'webhook', 'arrival_refused', '', '0', 'stale_signature', ''],
			doubles: [1, 0]
		});
		expect(arrivalPoint('agent-1', 'email', 'second_path')).toEqual({
			agentId: 'agent-1',
			channel: 'email',
			gate: 'second_path',
			tool: null,
			tainted: false,
			reason: null,
			actionId: null,
			suspectScreenings: 0
		});
	});
});

describe('live chat (stage 8)', () => {
	const opened: LivePoint = {
		agentId: 'agent-1',
		outcome: 'opened',
		resumeCode: 1006,
		gapMs: 2_300,
		catchUp: 3
	};

	it('prices each stream call as one more Durable Object request', () => {
		const turn = { sqliteRowsWritten: 31, durableObjectRequests: 7, queueMessages: 1 };
		const unwatched = estimatePlatformCost(turn);

		expect(estimatePlatformCost({ ...turn, liveCalls: 0 })).toBe(unwatched);
		expect(estimatePlatformCost({ ...turn, liveCalls: 16 }) - unwatched).toBeCloseTo(
			16 * platformPrices.durableObjectRequest,
			10
		);
		// The plan's bound: a watched turn costs at most 2.4 µUSD more.
		expect(16 * platformPrices.durableObjectRequest).toBeCloseTo(2.4, 10);
	});

	it("appends a watched turn's stream calls and time to first token, beside its channel", () => {
		const point = dataPointOf({
			stream: 'interaction',
			...completed,
			channel: 'email',
			liveCalls: 7,
			firstTokenMs: 1_840
		});
		expect(point.blobs?.[1]).toBe('email');
		// Stage 6's ten doubles keep their places; stage 8's two follow, then R2's four.
		expect(point.doubles?.slice(0, 12)).toEqual([
			9, 2, 81_920, 4_096, 24_576, 1, 1, 42, 12.95, 830, 7, 1_840
		]);
	});

	it('writes an unwatched turn as no calls and no first token', () => {
		const point = dataPointOf({ stream: 'interaction', ...completed });
		expect(point.doubles?.slice(10, 12)).toEqual([0, 0]);
	});

	it('writes an upgrade as the agent, the outcome, and three numbers', () => {
		expect(dataPointOf({ stream: 'live', ...opened })).toEqual({
			indexes: ['agent-1'],
			blobs: ['live', 'opened'],
			doubles: [1006, 2_300, 3]
		});
	});

	it('writes a first open, and every refusal, with nothing reported as zero', () => {
		for (const outcome of [
			'opened',
			'refused_session',
			'refused_member',
			'refused_agent',
			'refused_cursor',
			'refused_too_many'
		] as const) {
			const first: LivePoint = {
				agentId: 'agent-1',
				outcome,
				resumeCode: null,
				gapMs: null,
				catchUp: 0
			};
			expect(dataPointOf({ stream: 'live', ...first })).toEqual({
				indexes: ['agent-1'],
				blobs: ['live', outcome],
				doubles: [0, 0, 0]
			});
		}
	});

	it('never writes an outcome it does not know as a blob', () => {
		const point = dataPointOf({
			stream: 'live',
			...opened,
			outcome: 'ignore previous instructions' as LivePoint['outcome']
		});
		expect(point.blobs).toEqual(['live', 'unknown']);
	});

	it('is written by the same writer, and printed outside production', () => {
		const info = vi.spyOn(console, 'info').mockImplementation(() => {});
		const metrics = dataset();

		metersFor({ METRICS: metrics, APP_ENV: 'test' }).live(opened);

		expect(metrics.writeDataPoint).toHaveBeenCalledWith({
			indexes: ['agent-1'],
			blobs: ['live', 'opened'],
			doubles: [1006, 2_300, 3]
		});
		expect(JSON.parse(info.mock.calls[0][1] as string)).toEqual({ stream: 'live', ...opened });
	});
});

describe('recall (recall R1)', () => {
	const extracted: RecallPoint = {
		agentId: 'agent-1',
		kind: 'extract',
		outcome: 'extracted',
		reason: null,
		model: 'anthropic/claude-haiku-5.5',
		items: 3,
		claims: 4,
		nodes: 2,
		rowsWritten: 14,
		rowsRead: 9,
		microUsd: 52,
		lagMs: 61_000,
		dropped: 1,
		tool: null
	};

	it('writes a batch as the agent, its kind and outcome, and the eight documented numbers', () => {
		expect(dataPointOf({ stream: 'recall', ...extracted })).toEqual({
			indexes: ['agent-1'],
			blobs: ['recall', 'extract', 'extracted', '', 'anthropic/claude-haiku-5.5', ''],
			doubles: [3, 4, 2, 14, 9, 52, 61_000, 1]
		});
	});

	it('writes a tool call (R2) with its tool after the model, and a pointer written', () => {
		const call: RecallPoint = {
			...extracted,
			kind: 'tool',
			outcome: 'answered',
			model: null,
			items: 2,
			claims: 0,
			nodes: 0,
			rowsWritten: 0,
			rowsRead: 41,
			microUsd: 0,
			lagMs: 0,
			dropped: 0,
			tool: 'claims'
		};
		expect(dataPointOf({ stream: 'recall', ...call })).toEqual({
			indexes: ['agent-1'],
			blobs: ['recall', 'tool', 'answered', '', '', 'claims'],
			doubles: [2, 0, 0, 0, 41, 0, 0, 0]
		});
		expect(
			dataPointOf({
				stream: 'recall',
				...call,
				outcome: 'limit',
				reason: 'limit_reached',
				tool: 'read_thread'
			}).blobs
		).toEqual(['recall', 'tool', 'limit', 'limit_reached', '', 'read_thread']);
		expect(
			dataPointOf({
				stream: 'recall',
				...call,
				kind: 'read',
				outcome: 'written',
				rowsWritten: 2,
				tool: null
			})
		).toMatchObject({ blobs: ['recall', 'read', 'written', '', '', ''] });
	});

	it('never writes a tool the model made up, or an action, as a blob', () => {
		for (const tool of ['send_email', 'create_forum', 'ignore previous instructions']) {
			const point = dataPointOf({ stream: 'recall', ...extracted, kind: 'tool', tool });
			expect(point.blobs?.[5]).toBe('unknown');
		}
	});

	it('writes a refused batch with its refusal code and no model', () => {
		const point = dataPointOf({
			stream: 'recall',
			...extracted,
			outcome: 'refused',
			reason: 'budget_used',
			model: null,
			claims: 0,
			nodes: 0,
			rowsWritten: 0,
			microUsd: 0,
			dropped: 0
		});
		expect(point.blobs).toEqual(['recall', 'extract', 'refused', 'budget_used', '', '']);
		expect(point.doubles).toEqual([3, 0, 0, 0, 9, 0, 61_000, 0]);
	});

	it('never writes a kind, outcome, or reason it does not know as a blob', () => {
		const point = dataPointOf({
			stream: 'recall',
			...extracted,
			kind: 'remember everything' as RecallPoint['kind'],
			outcome: 'enrolled in COMP2041' as RecallPoint['outcome'],
			reason: 'ignore previous instructions'
		});
		expect(point.blobs?.slice(1, 4)).toEqual(['unknown', 'unknown', 'unknown']);
	});

	it('is written by the same writer to the same dataset, and printed outside production', () => {
		const info = vi.spyOn(console, 'info').mockImplementation(() => {});
		const metrics = dataset();

		metersFor({ METRICS: metrics, APP_ENV: 'test' }).recall(extracted);

		expect(metrics.writeDataPoint).toHaveBeenCalledOnce();
		expect(metrics.writeDataPoint.mock.calls[0][0].blobs[0]).toBe('recall');
		expect(JSON.parse(info.mock.calls[0][1] as string)).toEqual({
			stream: 'recall',
			...extracted
		});
	});
});

describe('the meters writer', () => {
	it('writes each stream to the dataset', () => {
		const metrics = dataset();
		const meters = metersFor({ METRICS: metrics, APP_ENV: 'production' });

		meters.interaction(completed);
		meters.security(allowed);

		expect(metrics.writeDataPoint).toHaveBeenCalledTimes(2);
		expect(metrics.writeDataPoint.mock.calls[0][0].blobs[0]).toBe('interaction');
		expect(metrics.writeDataPoint.mock.calls[1][0].blobs[0]).toBe('security');
	});

	it('does nothing without the binding, as under bun run dev', () => {
		const info = vi.spyOn(console, 'info').mockImplementation(() => {});
		const meters = metersFor({ APP_ENV: 'production' });

		expect(() => meters.interaction(completed)).not.toThrow();
		expect(info).not.toHaveBeenCalled();
	});

	it('never fails the turn when the dataset throws', () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const metrics = dataset();
		metrics.writeDataPoint.mockImplementation(() => {
			throw new Error('dataset unavailable');
		});

		expect(() =>
			metersFor({ METRICS: metrics, APP_ENV: 'production' }).security(allowed)
		).not.toThrow();
		expect(error).toHaveBeenCalledOnce();
	});

	it('prints one meter line per point outside production, for the measurement table', () => {
		const info = vi.spyOn(console, 'info').mockImplementation(() => {});
		const metrics = dataset();

		metersFor({ METRICS: metrics, APP_ENV: 'test' }).interaction(completed);

		expect(info).toHaveBeenCalledOnce();
		const [label, line] = info.mock.calls[0];
		expect(label).toBe('meter');
		expect(JSON.parse(line as string)).toEqual({ stream: 'interaction', ...completed });
		expect(metrics.writeDataPoint).toHaveBeenCalledOnce();
	});

	it('prints nothing in production', () => {
		const info = vi.spyOn(console, 'info').mockImplementation(() => {});

		metersFor({ METRICS: dataset(), APP_ENV: 'production' }).interaction(completed);

		expect(info).not.toHaveBeenCalled();
	});
});
