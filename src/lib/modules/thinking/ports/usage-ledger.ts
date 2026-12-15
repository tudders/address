import type { LedgerScope } from '../domain/agent';
import type { ModelProfile, TokenUsage } from '../domain/model';
import type { MicroUsd } from '../domain/money';
import type { Refusal } from '../domain/refusal';
import type { AgentKey } from '../domain/routing';
import type { TaskKind } from '../domain/task';
import type { CostSource, DailyTotal, UsageRecord } from '../domain/usage';

// "Something must hold each agent's spending, and decide atomically whether one more call fits." Two
// calls racing for the last of a budget must not both win, so the check and the reservation are one
// step, inside the agent's ledger.

/** Everything `route()` needs except today's spend, which only the ledger knows for certain. */
export interface ReservationRequest extends LedgerScope {
	readonly task: TaskKind;
	readonly causeId: string | null;
	readonly chain: readonly ModelProfile[];
	/**
	 * The settings version the chain and cap were read at. The ledger grants nothing against
	 * settings older than its own: a budget or key saved since then applies to this call too.
	 */
	readonly settingsVersion: number;
	/**
	 * Outside production, an agent with no key rehearses (a fake model answers). Then the ledger
	 * routes as if a key were there; it still returns `key: null`.
	 */
	readonly rehearsal: boolean;
	/** The agent's daily cap, from its settings. */
	readonly cap: MicroUsd;
	readonly inputTokens: number;
	readonly maxOutputTokens: number;
	/**
	 * The share of the daily cap this thought may reach, (0, 1]; default 1 (recall R2). The backlog
	 * asks 0.5, so history never spends the half of a day's budget turns need.
	 */
	readonly budgetShare?: number;
	/**
	 * The call may search the web (recall R2, decision 4): each model's worst case also holds
	 * `searchRules` at its `otherPrices.perSearch` and input price.
	 */
	readonly webSearch?: boolean;
	readonly at: Date;
}

/** Holds one more model call on an open reservation (recall R2, decision 2). */
export interface ExtendRequest extends LedgerScope {
	readonly reservationId: string;
	/** The model the reservation holds for; its prices price the next call's worst case. */
	readonly model: ModelProfile;
	/** What every call on this reservation has cost so far, in total. */
	readonly spentMicroUsd: MicroUsd;
	readonly inputTokens: number;
	readonly maxOutputTokens: number;
	readonly settingsVersion: number;
	readonly budgetShare?: number;
	/** As `ReservationRequest.webSearch`. */
	readonly webSearch?: boolean;
	readonly at: Date;
}

export type Extension = (
	| { readonly ok: true; readonly estimate: MicroUsd }
	/** Refused: the next call does not fit. Nothing changed; settle what was spent. */
	| { readonly ok: false; readonly stale?: false; readonly refusal: Refusal }
	/** Settings changed since the reservation. Nothing changed; settle, re-read, reserve again. */
	| { readonly ok: false; readonly stale: true }
) & { readonly meter?: LedgerMeter };

/**
 * What one ledger call wrote and the ledger's size after it, for the meters (agents stage 6). A
 * ledger that cannot tell (the in-memory one) leaves it out.
 */
export interface LedgerMeter {
	readonly rowsWritten: number;
	readonly databaseSize: number;
}

export type Reservation = (
	| {
			readonly ok: true;
			readonly id: string;
			readonly model: ModelProfile;
			readonly estimate: MicroUsd;
			readonly fallbacks: readonly ModelProfile[];
			/** The agent's sealed key, for the gateway. Null only while rehearsing. */
			readonly key: AgentKey | null;
	  }
	/** Refused. The refusal is already recorded as usage at no cost. */
	| { readonly ok: false; readonly stale?: false; readonly refusal: Refusal }
	/** The settings changed since they were read. Nothing was held or recorded; read and route again. */
	| { readonly ok: false; readonly stale: true }
) & { readonly meter?: LedgerMeter };

/** A settled call's record, with what settling it wrote. */
export type SettledUsage = UsageRecord & { readonly meter?: LedgerMeter };

export interface Settlement {
	readonly reservationId: string;
	readonly outcome: 'answered' | 'failed';
	readonly tokens: TokenUsage;
	readonly costMicroUsd: MicroUsd;
	readonly costSource: CostSource;
	readonly latencyMs: number;
	readonly at: Date;
	/**
	 * Model calls this reservation covered, answered or failed (recall R2). Absent means 1. Tokens
	 * and cost are then totals over the calls.
	 */
	readonly calls?: number;
}

export interface UsageLedger {
	/** Routes against the agent's spend today and holds the worst-case cost, in one atomic step. */
	reserve(request: ReservationRequest): Promise<Reservation>;
	/**
	 * Holds one more call on an open reservation (recall R2): its estimate becomes `spentMicroUsd`
	 * plus the next call's worst case, if today's spend, every other open hold, and that fit under
	 * cap × share. One row (`UPDATE reservation SET estimate`). Settles nothing.
	 */
	extend(request: ExtendRequest): Promise<Extension>;
	/** Replaces a reservation with what the call actually cost, and records it. */
	settle(scope: LedgerScope, settlement: Settlement): Promise<SettledUsage>;
	/** The agent's running totals from `fromDay` to `toDay` inclusive (`YYYY-MM-DD`, UTC). */
	totals(scope: LedgerScope, fromDay: string, toDay: string): Promise<readonly DailyTotal[]>;
	/** The agent's most recent usage records, newest first. */
	recent(scope: LedgerScope, limit: number): Promise<readonly UsageRecord[]>;
	/**
	 * A connection was reconnected (`key` is its new seal) or revoked (`key` is null). A ledger whose
	 * key is that connection takes the change and raises its settings version; any other ledger, and
	 * one never written, changes nothing. True when this ledger changed.
	 */
	rekey(scope: LedgerScope, connectionId: string, key: AgentKey | null): Promise<boolean>;
}
