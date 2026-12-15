import type { LedgerScope } from '../../domain/agent';
import { capFor, dayOf } from '../../domain/budget';
import {
	defaultSettings,
	extension,
	route,
	type AgentKey,
	type StoredSettings
} from '../../domain/routing';
import type { AgentBudget, DailyTotal, UsageRecord } from '../../domain/usage';
import type { SettingsStore } from '../../ports/settings-store';
import type { Extension, Reservation, UsageLedger } from '../../ports/usage-ledger';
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
	estimate: number;
	at: number;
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
	const settings = new Map<string, { stored: StoredSettings; sealed: string | null; at: Date }>();
	const keyOf = (agentId: string): AgentKey | null => {
		const kept = settings.get(agentId);
		return kept?.stored.key && kept.sealed ? { ...kept.stored.key, sealed: kept.sealed } : null;
	};
	function save(agentId: string, stored: Omit<StoredSettings, 'version'>, key: AgentKey | null) {
		const previous = settings.get(agentId)?.stored ?? defaultSettings;
		const next: StoredSettings = {
			...stored,
			key: key ? { connectionId: key.connectionId, label: key.label } : null,
			version: previous.version + 1
		};
		settings.set(agentId, { stored: next, sealed: key?.sealed ?? null, at: next.updatedAt! });
		return next;
	}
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

	const spent = (agentId: string, day: string, at: number, except = '') => {
		const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
		const settled = recordsOf(agentId).filter((r) => chargedDay(r) === day);
		const live = [...held.values()].filter(
			(h) =>
				h.agentId === agentId && h.day === day && h.at > at - reservationTtlMs && h.id !== except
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
				calls: total.calls + record.calls,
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
		async key(scope) {
			claim(scope);
			return keyOf(scope.agent.id);
		},
		async write(scope, change) {
			claim(scope);
			const key = change.key === undefined ? keyOf(scope.agent.id) : change.key;
			const stored = save(
				scope.agent.id,
				{
					routes: change.settings.routes,
					dailyBudgetMicroUsd: change.settings.dailyBudgetMicroUsd,
					key: null,
					updatedAt: change.at,
					updatedBy: change.actor
				},
				key
			);
			touched.set(scope.agent.id, change.at);
			return stored;
		},
		async rekey(scope, connectionId, key) {
			const kept = settings.get(scope.agent.id);
			if (!kept || kept.stored.key?.connectionId !== connectionId) return false;
			claim(scope);
			save(
				scope.agent.id,
				{ ...kept.stored, updatedAt: new Date(), updatedBy: 'platform:integrations' },
				key
			);
			return true;
		},
		async reserve(request): Promise<Reservation> {
			claim(request);
			const current = settings.get(request.agent.id)?.stored ?? defaultSettings;
			if (current.version !== request.settingsVersion) return { ok: false, stale: true };
			const key = keyOf(request.agent.id);
			const at = request.at.getTime();
			const day = dayOf(request.at);
			const decision = route({
				...request,
				cap: capFor(request.cap, request.budgetShare),
				keyConnected: key !== null || request.rehearsal,
				spent: spent(request.agent.id, day, at)
			});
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
						at: request.at,
						calls: 1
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
				host: decision.model.provider,
				causeId: request.causeId,
				estimate: decision.estimate,
				at
			});
			return {
				ok: true,
				id,
				model: decision.model,
				estimate: decision.estimate,
				fallbacks: decision.fallbacks,
				key
			};
		},
		// As the Durable Object's: one more call's worst case on the open hold, or nothing changed.
		async extend(request): Promise<Extension> {
			claim(request);
			const current = settings.get(request.agent.id)?.stored ?? defaultSettings;
			if (current.version !== request.settingsVersion) return { ok: false, stale: true };
			const hold = held.get(request.reservationId);
			if (!hold || hold.agentId !== request.agent.id) {
				throw new Error(`No reservation ${request.reservationId} to extend.`);
			}
			const at = request.at.getTime();
			const decision = extension({
				model: request.model,
				spent: spent(request.agent.id, hold.day, at, hold.id),
				spentSoFar: request.spentMicroUsd,
				cap: capFor(current.dailyBudgetMicroUsd, request.budgetShare),
				inputTokens: request.inputTokens,
				maxOutputTokens: request.maxOutputTokens,
				webSearch: request.webSearch === true
			});
			if (!decision.ok) return { ok: false, refusal: decision.refusal };
			hold.estimate = decision.estimate;
			hold.at = at;
			return { ok: true, estimate: decision.estimate };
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
				at: settlement.at,
				calls: Math.max(1, Math.round(settlement.calls ?? 1))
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
