import type { LedgerScope } from '../../domain/agent';
import { dayOf } from '../../domain/budget';
import { defaultSettings, route, type StoredSettings } from '../../domain/routing';
import type { AgentBudget, DailyTotal, UsageRecord } from '../../domain/usage';
import type { SettingsStore } from '../../ports/settings-store';
import type { Reservation, UsageLedger } from '../../ports/usage-ledger';
import type { UsageRollup } from '../../ports/usage-rollup';

// Agents' ledgers, their settings, and the organisations' rollups, in memory: for tests and for
// rehearsing without a Durable Object. It keeps the same rules as the Durable Objects (each agent's
// budget checked against its own spend plus live reservations, settle once, refusals recorded at no
// cost, a ledger bound to one agent of one organisation) but no history survives the process. The
// rollup is computed on read, so it is never behind.

const reservationTtlMs = 10 * 60_000;

interface Held {
	readonly id: string;
	readonly organizationId: string;
	readonly agentId: string;
	readonly day: string;
	readonly agent: string;
	readonly task: string;
	readonly model: string;
	readonly host: string;
	readonly causeId: string | null;
	readonly estimate: number;
	readonly at: number;
}

export interface InMemoryLedger extends UsageLedger, SettingsStore {
	/** The organisations' overviews, computed from the agents' ledgers on read. */
	readonly rollup: UsageRollup;
	/** Every usage record, oldest first, across every agent. For assertions. */
	readonly records: readonly UsageRecord[];
	/** Reservations not yet settled. */
	readonly held: readonly Held[];
}

export function createInMemoryLedger(
	newId: () => string = () => crypto.randomUUID()
): InMemoryLedger {
	const owners = new Map<string, LedgerScope>();
	const settings = new Map<string, { stored: StoredSettings; at: Date }>();
	const held = new Map<string, Held>();
	const records: UsageRecord[] = [];
	// Which agent each record belongs to, and the day it is charged to (its reservation's day).
	const agentOfRecord = new Map<string, string>();
	const dayOfRecord = new Map<string, string>();
	const chargedDay = (record: UsageRecord) => dayOfRecord.get(record.id) ?? dayOf(record.at);

	function claim(scope: LedgerScope): void {
		const owner = owners.get(scope.agent.id);
		if (!owner) owners.set(scope.agent.id, scope);
		else if (owner.organizationId !== scope.organizationId) {
			throw new Error('This ledger belongs to another agent.');
		}
	}

	const recordsOf = (agentId: string) => records.filter((r) => agentOfRecord.get(r.id) === agentId);

	function push(agentId: string, record: UsageRecord, day: string): void {
		agentOfRecord.set(record.id, agentId);
		dayOfRecord.set(record.id, day);
		records.push(record);
	}

	const spent = (agentId: string, day: string, at: number) => {
		const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
		const settled = recordsOf(agentId).filter((r) => chargedDay(r) === day);
		const live = [...held.values()].filter(
			(h) => h.agentId === agentId && h.day === day && h.at > at - reservationTtlMs
		);
		return sum(settled.map((r) => r.costMicroUsd)) + sum(live.map((h) => h.estimate));
	};

	function totalsOf(mine: readonly UsageRecord[], fromDay: string, toDay: string): DailyTotal[] {
		const totals = new Map<string, DailyTotal>();
		for (const record of mine) {
			const day = chargedDay(record);
			if (day < fromDay || day > toDay) continue;
			const key = [day, record.agent, record.model, record.task].join('\u0000');
			const total = totals.get(key) ?? {
				day,
				agent: record.agent,
				model: record.model,
				task: record.task,
				calls: 0,
				answered: 0,
				failed: 0,
				refused: 0,
				inputTokens: 0,
				outputTokens: 0,
				cachedInputTokens: 0,
				costMicroUsd: 0
			};
			totals.set(key, {
				...total,
				calls: total.calls + 1,
				answered: total.answered + (record.outcome === 'answered' ? 1 : 0),
				failed: total.failed + (record.outcome === 'failed' ? 1 : 0),
				refused: total.refused + (record.outcome === 'refused' ? 1 : 0),
				inputTokens: total.inputTokens + record.tokens.inputTokens,
				outputTokens: total.outputTokens + record.tokens.outputTokens,
				cachedInputTokens: total.cachedInputTokens + record.tokens.cachedInputTokens,
				costMicroUsd: total.costMicroUsd + record.costMicroUsd
			});
		}
		return [...totals.values()];
	}

	// When an agent last changed anything, for the rollup's `reportedAt`.
	const touched = new Map<string, Date>();

	return {
		records,
		get held() {
			return [...held.values()];
		},
		async read(scope) {
			claim(scope);
			return settings.get(scope.agent.id)?.stored ?? defaultSettings;
		},
		async write(scope, change) {
			claim(scope);
			const previous = settings.get(scope.agent.id)?.stored ?? defaultSettings;
			const stored: StoredSettings = {
				...change.settings,
				version: previous.version + 1,
				updatedAt: change.at,
				updatedBy: change.actor
			};
			settings.set(scope.agent.id, { stored, at: change.at });
			touched.set(scope.agent.id, change.at);
			return stored;
		},
		async reserve(request): Promise<Reservation> {
			claim(request);
			const at = request.at.getTime();
			const day = dayOf(request.at);
			const decision = route({ ...request, spent: spent(request.agent.id, day, at) });
			touched.set(request.agent.id, request.at);
			if (!decision.ok) {
				push(
					request.agent.id,
					{
						id: newId(),
						organizationId: request.organizationId,
						agent: request.agent.id,
						task: request.task,
						model: null,
						host: null,
						tokens: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0 },
						costMicroUsd: 0,
						costSource: 'none',
						latencyMs: 0,
						causeId: request.causeId,
						outcome: 'refused',
						refusal: decision.refusal.code,
						at: request.at
					},
					day
				);
				return { ok: false, refusal: decision.refusal };
			}
			const id = newId();
			held.set(id, {
				id,
				organizationId: request.organizationId,
				agentId: request.agent.id,
				day,
				agent: request.agent.id,
				task: request.task,
				model: decision.model.id,
				host: decision.model.host,
				causeId: request.causeId,
				estimate: decision.estimate,
				at
			});
			return {
				ok: true,
				id,
				model: decision.model,
				estimate: decision.estimate,
				fallbacks: decision.fallbacks
			};
		},
		async settle(scope, settlement) {
			claim(scope);
			const existing = records.find((r) => r.id === settlement.reservationId);
			if (existing) return existing;
			const reservation = held.get(settlement.reservationId);
			if (!reservation || reservation.agentId !== scope.agent.id) {
				throw new Error(`No reservation ${settlement.reservationId} to settle.`);
			}
			held.delete(reservation.id);
			const record: UsageRecord = {
				id: reservation.id,
				organizationId: reservation.organizationId,
				agent: reservation.agent,
				task: reservation.task,
				model: reservation.model,
				host: reservation.host,
				tokens: settlement.tokens,
				costMicroUsd: settlement.costMicroUsd,
				costSource: settlement.costSource,
				latencyMs: settlement.latencyMs,
				causeId: reservation.causeId,
				outcome: settlement.outcome,
				refusal: null,
				at: settlement.at
			};
			push(scope.agent.id, record, reservation.day);
			touched.set(scope.agent.id, settlement.at);
			return record;
		},
		async totals(scope, fromDay, toDay) {
			claim(scope);
			return totalsOf(recordsOf(scope.agent.id), fromDay, toDay);
		},
		async recent(scope, limit) {
			claim(scope);
			return recordsOf(scope.agent.id)
				.sort((a, b) => b.at.getTime() - a.at.getTime() || b.id.localeCompare(a.id))
				.slice(0, limit);
		},
		rollup: {
			// Every agent of the organisation that has changed anything, as its ledger would report it.
			async read(organizationId, fromDay, toDay) {
				const agents: AgentBudget[] = [];
				const totals: DailyTotal[] = [];
				for (const [agentId, owner] of owners) {
					const at = touched.get(agentId);
					if (owner.organizationId !== organizationId || !at) continue;
					agents.push({
						agentId,
						name: owner.agent.name,
						dailyBudgetMicroUsd: (settings.get(agentId)?.stored ?? defaultSettings)
							.dailyBudgetMicroUsd,
						reportedAt: at
					});
					totals.push(...totalsOf(recordsOf(agentId), fromDay, toDay));
				}
				agents.sort((a, b) => a.name.localeCompare(b.name) || a.agentId.localeCompare(b.agentId));
				return { agents, totals };
			}
		}
	};
}
