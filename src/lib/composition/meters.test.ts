import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	arrivalPoint,
	dataPointOf,
	estimatePlatformCost,
	metersFor,
	platformPrices,
	type InteractionPoint,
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
	latencyMs: 830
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
			doubles: [9, 2, 81_920, 4_096, 24_576, 1, 1, 42, 12.95, 830]
		});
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
