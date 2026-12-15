import { decodeCursor, pageFrom, type Page } from '$lib/shared/keyset-cursor';
import {
	addressOf,
	constitutionOf,
	type AgentProfile,
	type HomeOwner,
	type Jurisdiction
} from '../../domain/agent';
import {
	actionReasonText,
	actionSummary,
	canonicalInput,
	placeIdOf,
	placeKeyOf,
	receiptOf,
	type Action,
	type ActionInput,
	type ActionOutcome,
	type ActionReason,
	type ActionResult,
	type ActionStatus,
	type ForumVisibility,
	type PlaceKey,
	type RecordedTool
} from '../../domain/action';
import {
	approvalReasonText,
	approvalTarget,
	statusAfter,
	type Approval,
	type ApprovalDecision,
	type ApprovalReason,
	type ApprovalStatus,
	type ApprovalView,
	type Resolved
} from '../../domain/approval';
import { splitQuoted } from '../../domain/email';
import { InvalidArrivalError } from '../../domain/errors';
import {
	hookAuthor,
	hookCapReason,
	hookRules,
	hookTarget,
	legacyHookId,
	readHookDelivery,
	type HookScope,
	type HookTrust,
	type IssuedHook
} from '../../domain/hook';
import { monotonicIds } from '../../domain/ids';
import {
	addressTarget,
	admits,
	type IssuedAddress,
	type MailPolicy
} from '../../domain/mail-address';
import { liveRules } from '../../domain/live';
import {
	chatLocale,
	ftsQueryOf,
	inboxRules,
	inboxTarget,
	itemIdOf,
	itemKey,
	mentionsIn,
	type EdgeDraft,
	type InboxEntry,
	type InboxQuery,
	type Item,
	type ItemDraft,
	type Trust
} from '../../domain/item';
import {
	isSettled,
	messageTarget,
	type Message,
	type MessageAnswering,
	type MessageStatus,
	type TurnOutcome
} from '../../domain/message';
import { gateFor, type Gate } from '../../domain/policy';
import { turnInstructions, type ResolvedProposal } from '../../domain/proposal';
import { chainReceipt, type Receipt, type ReceiptDraft } from '../../domain/receipt';
import {
	initiatorOf,
	turnRules,
	turnTaint,
	type HomeMeter,
	type Initiator,
	type TurnChannel,
	type TurnContext,
	type TurnPart
} from '../../domain/turn';
import type {
	AddressIssue,
	Admission,
	AgentOpening,
	ArriveResult,
	Arrived,
	HomeAmendment,
	HomeArrival,
	HomeBirth,
	HomePost,
	HookDeliveryInput,
	HookIssue,
	HookReceived,
	ItemView,
	LatestMessages,
	LoadedRecallFixture,
	RecallFixtureOptions,
	LegacyHook,
	ListedHook,
	MailSeen,
	Posted
} from '../../ports/agent-homes';
import type { ListingProjection } from '../../ports/agent-directory';
import type { ExtractPointer, RecordedExtraction } from '../../ports/extract-homes';
import {
	changeRecallSettings,
	recallOffered,
	recallRules,
	recallSettingsOf,
	type CitedRead,
	type ExtractionBatch,
	type ExtractionWrite,
	type RecallChange,
	type RecallStatus,
	type StoredRecallSettings,
	type TurnRecall,
	type Window
} from '../../domain/recall';
import { turnToolRules, type RecallCall } from '../../domain/turn-tools';
import type {
	ActionContext,
	Completed,
	Proposed,
	ReadRecord,
	RecallReply,
	RecordedRead,
	Settled,
	TurnNotes
} from '../../ports/turn-homes';
import type { Turn } from '../../ports/turns';
import { verifyDelivery } from './hook-signature';
import {
	cursorTag,
	decodeArrival,
	encodeArrival,
	encodeHistory,
	encodeSeq,
	entryColumns,
	inboxMigration,
	itemColumns,
	readFeedCursor,
	readHistoryCursor,
	snippetClose,
	snippetOpen,
	toEdge,
	toEntity,
	toEntry,
	toItem,
	toMessage,
	type EdgeRow,
	type EntityRow,
	type EntryRow,
	type ItemRow
} from './inbox-schema';
import { RecallAnswers } from './recall-answers';
import type { FixtureHome } from './recall-fixture.testing';
import {
	emptyBacklog,
	recallMeta,
	recallMigration,
	labelByOf,
	recallMigration12,
	watermarkValue
} from './recall-schema';
import {
	handOnDue,
	RecallStore,
	type BacklogStep,
	type DayBounds,
	type RecallNode,
	type RecallPage,
	type Tail
} from './recall-store';

// The SQL inside one agent's home. `AgentHome` (the Durable Object) is a thin RPC shell over this,
// so the same code runs and is tested against Node's SQLite.
//
// Schema changes are an ordered list of migrations, and the version is stored in the home itself.
// There can be millions of homes and no way to enumerate them, so nothing migrates them in bulk.
// Each home brings itself up to date when it next wakes, which costs a single read once it is
// current. Never edit a shipped migration. Add a new one at the end.

/**
 * One step of a migration: SQL, or code that writes SQL it can only know at migration time (a
 * partial index's bound is a literal). Code steps run inside the migration's transaction like SQL.
 */
type MigrationStep = string | ((sql: Sql) => void);

/** The highest `n` stored before home migration 8. Items up to it keep their old redelivery index. */
const legacyItemsKey = 'legacy_items_through';

const migrations: readonly (readonly MigrationStep[])[] = [
	// 1. Stage 1: the profile and the append-only receipt log. Written with IF NOT EXISTS because
	// homes born before versioning already have these tables.
	[
		`CREATE TABLE IF NOT EXISTS profile (
			agent_id TEXT PRIMARY KEY,
			handle TEXT NOT NULL,
			name TEXT NOT NULL,
			purpose TEXT NOT NULL,
			version INTEGER NOT NULL,
			born_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS receipt (
			id TEXT PRIMARY KEY,
			actor TEXT NOT NULL,
			verb TEXT NOT NULL,
			target TEXT NOT NULL,
			target_version INTEGER NOT NULL,
			result TEXT NOT NULL,
			content_hash TEXT NOT NULL,
			occurred_at INTEGER NOT NULL,
			cause_id TEXT REFERENCES receipt(id),
			root_cause_id TEXT NOT NULL,
			depth INTEGER NOT NULL,
			witness TEXT NOT NULL,
			signature TEXT
		)`,
		`CREATE INDEX IF NOT EXISTS receipt_occurred_at_idx ON receipt (occurred_at)`
	],
	// 2. Discovery setting, an exact keyset index for the trail, and the outbox.
	[
		`ALTER TABLE profile ADD COLUMN discoverable INTEGER NOT NULL DEFAULT 1`,
		`DROP INDEX IF EXISTS receipt_occurred_at_idx`,
		`CREATE INDEX receipt_occurred_at_id_idx ON receipt (occurred_at, id)`,
		// Changes the directory still has to hear about. Written in the same transaction as the change
		// itself and deleted only once delivered, so delivery is at-least-once. Projections are
		// version-guarded, so delivering twice is harmless.
		`CREATE TABLE outbox (
			id TEXT PRIMARY KEY,
			kind TEXT NOT NULL,
			payload TEXT NOT NULL,
			created_at INTEGER NOT NULL
		)`
	],
	// 3. The conversation between the owner and the agent (chat, build step 3).
	[
		// `seq` is the message's place in the home's change feed. It is taken from one counter on every
		// insert *and* every status change, so a reader catching up with `seq > cursor` sees a message
		// again when its status moves on. Unique, so the feed read is one index range.
		// `(author, client_id)` is the retry key: one sender's clientId names one message, for ever.
		// Agent replies have no client id; SQLite treats NULLs as distinct, so they never collide.
		`CREATE TABLE message (
			id TEXT PRIMARY KEY,
			seq INTEGER NOT NULL UNIQUE,
			author TEXT NOT NULL,
			client_id TEXT,
			body TEXT NOT NULL,
			content_hash TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			cause_id TEXT REFERENCES message (id),
			status TEXT NOT NULL,
			reason TEXT,
			receipt_id TEXT NOT NULL REFERENCES receipt (id)
		)`
	],
	// 4. The unified inbox (stage 3): every channel's items in one table, moved from `message`, with
	// entities, structural edges, full-text search, and the webhook secret. See `inbox-schema.ts`.
	inboxMigration,
	// 5. Identity is the id, and mail addresses are issued by the agent (ADR 0007). The handle goes:
	// every address in the home is built from `agent_id`. `mail_address` holds each address the agent
	// has given out, to whom, on what terms, and whether it has been taken back.
	[
		`ALTER TABLE profile DROP COLUMN handle`,
		`CREATE TABLE mail_address (
			id TEXT PRIMARY KEY,
			local_part TEXT NOT NULL UNIQUE,
			given_to TEXT NOT NULL,
			label TEXT,
			accept TEXT NOT NULL,
			sender TEXT,
			until INTEGER,
			issued_at INTEGER NOT NULL,
			revoked_at INTEGER,
			receipt_id TEXT NOT NULL REFERENCES receipt (id)
		)`,
		`CREATE INDEX mail_address_issued_at_id_idx ON mail_address (issued_at, id)`
	],
	// 6. The home owns itself (stage 4): which organisation it belongs to, who birthed it, and the
	// jurisdiction it was created in. Null in a home born before this stage until it is adopted.
	[
		`ALTER TABLE profile ADD COLUMN organization_id TEXT`,
		`ALTER TABLE profile ADD COLUMN born_by TEXT`,
		`ALTER TABLE profile ADD COLUMN jurisdiction TEXT`
	],
	// 7. One accountable action (stage 6): the action a turn proposed, recorded before it is
	// dispatched, and the approval that holds one (ADR 0005 rule 5b). Receipts carry the action id,
	// and the agent's own words become `self`.
	[
		`CREATE TABLE action (
			id TEXT PRIMARY KEY,
			message_id TEXT NOT NULL REFERENCES item (id),
			cause_receipt_id TEXT NOT NULL REFERENCES receipt (id),
			initiator TEXT NOT NULL,
			tool TEXT NOT NULL,
			destination TEXT,
			visibility TEXT,
			input TEXT NOT NULL,
			input_hash TEXT NOT NULL,
			tainted INTEGER NOT NULL,
			status TEXT NOT NULL,
			reason TEXT,
			result TEXT,
			receipt_id TEXT REFERENCES receipt (id),
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL
		)`,
		// One action per turn: the count bound, and what makes `propose` idempotent.
		`CREATE UNIQUE INDEX action_message_idx ON action (message_id)`,
		// "Has this agent acted on this place?" for rule 5b's known destinations.
		`CREATE INDEX action_destination_idx ON action (destination) WHERE status = 'completed'`,
		`CREATE TABLE approval (
			id TEXT PRIMARY KEY,
			action_id TEXT NOT NULL UNIQUE REFERENCES action (id),
			reason TEXT NOT NULL,
			status TEXT NOT NULL,
			requested_at INTEGER NOT NULL,
			resolved_by TEXT,
			resolved_at INTEGER,
			receipt_id TEXT REFERENCES receipt (id)
		)`,
		`CREATE INDEX approval_pending_idx ON approval (requested_at, id) WHERE status = 'pending'`,
		`ALTER TABLE receipt ADD COLUMN action_id TEXT`,
		// The agent's own words are `self`, not `content` (ADR 0005, amended).
		`UPDATE item SET trust = 'self'
		 WHERE channel = 'chat' AND author = (SELECT 'agent:' || agent_id FROM profile)`
	],
	// 8. The row diet (stage 9). An item that arrives with a sender's id gets an id derived from it
	// (`itemIdOf`), so the item's own id index is the redelivery check and `item_external_idx` goes.
	// Items stored before this migration keep their ids, so a partial index over exactly those keeps
	// their check. Its bound is the highest `n` now, written as a literal (a partial index cannot hold
	// a parameter or a subquery), and kept in `meta` so a lookup can name it. A home born after stage 9
	// has no items here, so its bound is 0 and it never reads the legacy index. No table is rebuilt:
	// `item` is a foreign-key parent (features/agents/stage9/docs/models.md).
	[
		(sql) => {
			const [{ legacy }] = sql
				.exec<{ legacy: number }>(`SELECT COALESCE(MAX(n), 0) AS legacy FROM item`)
				.toArray();
			const bound = Math.trunc(Number(legacy));
			sql.exec(
				`INSERT INTO meta (key, value) VALUES (?, ?)
				 ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
				legacyItemsKey,
				bound
			);
			sql.exec(
				`CREATE UNIQUE INDEX item_legacy_external_idx ON item (external_id, author)
				 WHERE external_id IS NOT NULL AND n <= ${bound}`
			);
		},
		`DROP INDEX item_external_idx`
	],
	// 9. Issued hooks (stage 7): several per agent, each given to one outside system, with its own
	// secret, trust, scope, and daily cap, revoked on its own. `hook` is a child table (it references
	// `receipt`, and nothing references it), so it can be rebuilt later. The secret every agent could
	// have before stage 7 becomes hook `legacy`: content trust, the old scheme, reachable only at the
	// old URL. Its receipt is its last rotation; a secret with no rotation receipt cannot exist
	// (rotation was its only writer), and the JOIN skips one if it did. The `secret` row stays, unread,
	// so stage 9 code rolled back still verifies; revoking hook `legacy` deletes it.
	[
		`CREATE TABLE hook (
			id TEXT PRIMARY KEY,
			given_to TEXT NOT NULL,
			label TEXT,
			trust TEXT NOT NULL CHECK (trust IN ('content', 'instruction')),
			scope TEXT,
			daily_turns INTEGER,
			scheme TEXT NOT NULL CHECK (scheme IN ('v1', 'legacy')),
			secret TEXT NOT NULL,
			issued_at INTEGER NOT NULL,
			revoked_at INTEGER,
			receipt_id TEXT NOT NULL REFERENCES receipt (id)
		)`,
		`CREATE INDEX hook_issued_at_id_idx ON hook (issued_at, id)`,
		`INSERT INTO hook (id, given_to, label, trust, scope, daily_turns, scheme, secret, issued_at,
			revoked_at, receipt_id)
		 SELECT 'legacy', 'legacy', 'Webhook from before stage 7', 'content', NULL, NULL, 'legacy',
			s.value, s.created_at, NULL, r.id
		 FROM secret s
		 JOIN receipt r ON r.id = (
			SELECT id FROM receipt
			WHERE verb = 'update' AND target = (SELECT 'agent:' || agent_id || '/hook' FROM profile)
			ORDER BY occurred_at DESC, id DESC LIMIT 1)
		 WHERE s.name = 'hook'`
	],
	// 10. The scan budget (docs/architecture/scan-budget.md): two indexes, so no read walks history.
	// Indexes only; no table is rebuilt (`item`, `action`, and `receipt` are foreign-key parents), and
	// code from before this migration reads a home after it unchanged.
	// - Fix 7: every approval page, newest first, walks this index under its LIMIT. +1 row per
	//   approval requested; resolving one changes neither column, so writes nothing to it.
	// - Fix 4: when a key was last named by an edge is the newest entry of `(to_key, kind)`. The
	//   index keeps its name and its entry count (one per edge), so an edge still writes 2 rows; the
	//   rebuild writes one entry per edge the home holds, once.
	[
		`CREATE INDEX approval_requested_idx ON approval (requested_at, id)`,
		`DROP INDEX edge_to_idx`,
		`CREATE INDEX edge_to_idx ON edge (to_key, kind, created_at)`
	],
	// 11. Recall (features/agents/recall, R1): `entity` gains an integer id (given when recall first
	// names a node; not rebuilt) and `hub`, the owner and the agent marked always-hubs, and the tables extraction
	// writes back to (`alias`, `claim`, `extraction`, `day_n`) or R2 will (`read_ptr`, `mention`).
	// Both watermarks and `recall_since` start at the newest item: what is stored before recall is
	// the backlog (R2's), never handed on by the alarm. See `recall-schema.ts`.
	recallMigration,
	// 12. Recall R2 (decision 8): `action.cites`, the reads an action's turn used, and
	// `read_ptr.meta`, a pointer's forum label and topics, so it answers from its own row. Nullable columns: no row is rewritten and
	// no index added, so no write moves. See `recall-schema.ts`.
	recallMigration12
];

/** Who records the owner of a home born before stage 4, from the directory's listing. */
export const adoptionActor = 'platform:directory';

export const schemaVersion = migrations.length;

type SqlValue = string | number | null;

/**
 * The slice of Durable Object storage the store uses. Node's SQLite stands in for it in tests.
 * `rowsWritten` and `databaseSize` are what the platform bills and what the meters report; a stand-in
 * may leave them out.
 */
export interface AgentStorage {
	readonly sql: {
		exec<T extends Record<string, SqlStorageValue>>(
			query: string,
			...bindings: SqlValue[]
		): { toArray(): T[]; readonly rowsWritten?: number; readonly rowsRead?: number };
		readonly databaseSize?: number;
	};
	transactionSync<T>(closure: () => T): T;
}

type Sql = {
	exec<T extends Record<string, SqlStorageValue>>(
		query: string,
		...bindings: SqlValue[]
	): { toArray(): T[] };
};

type ProfileRow = {
	agent_id: string;
	name: string;
	purpose: string;
	version: number;
	discoverable: number;
	born_at: number;
	organization_id: string | null;
	born_by: string | null;
	jurisdiction: string | null;
};

type ReceiptRow = {
	id: string;
	actor: string;
	verb: string;
	target: string;
	target_version: number;
	result: string;
	content_hash: string;
	occurred_at: number;
	cause_id: string | null;
	root_cause_id: string;
	depth: number;
	witness: string;
	signature: string | null;
	action_id: string | null;
};

type ActionRow = {
	id: string;
	message_id: string;
	cause_receipt_id: string;
	initiator: string;
	tool: string;
	destination: string | null;
	visibility: string | null;
	input: string;
	input_hash: string;
	tainted: number;
	status: string;
	reason: string | null;
	result: string | null;
	receipt_id: string | null;
	created_at: number;
	updated_at: number;
	/** Home migration 12 (recall R2): JSON `CitedRead[]`, null for none. Absent before it. */
	cites?: string | null;
};

type ApprovalRow = {
	id: string;
	action_id: string;
	reason: string;
	status: string;
	requested_at: number;
	resolved_by: string | null;
	resolved_at: number | null;
	receipt_id: string | null;
};

type OutboxRow = { id: string; kind: string; payload: string };

const receiptColumns = `id, actor, verb, target, target_version, result, content_hash, occurred_at,
	cause_id, root_cause_id, depth, witness, signature, action_id`;

/** The pre-stage-7 webhook secret's row name. Read by stage 9 code only; deleted with hook `legacy`. */
const hookSecretName = 'hook';

type HookRow = {
	id: string;
	given_to: string;
	label: string | null;
	trust: string;
	scope: string | null;
	daily_turns: number | null;
	scheme: string;
	secret: string;
	issued_at: number;
	revoked_at: number | null;
	receipt_id: string;
};

function toHook(row: HookRow): IssuedHook {
	return {
		id: row.id,
		givenTo: row.given_to,
		label: row.label,
		trust: row.trust as HookTrust,
		scope: row.scope ? (JSON.parse(row.scope) as HookScope) : null,
		dailyTurns: row.daily_turns,
		scheme: row.scheme as IssuedHook['scheme'],
		issuedAt: new Date(row.issued_at),
		revokedAt: row.revoked_at === null ? null : new Date(row.revoked_at)
	};
}

/** Midnight UTC of the day `at` is in: a hook's cap counts the UTC day, as budgets do. */
function startOfDayUtc(at: Date): number {
	return Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
}

/**
 * What the home still has to hand on: a profile change the directory has not heard about, or a
 * granted action. Stored messages are not outbox rows since stage 9: the alarm finds them by the
 * turn watermark (`turnsPending`). A `turn` row is only ever one written before home migration 8,
 * delivered once.
 */
export type OutboxItem =
	| { readonly id: string; readonly kind: 'listing'; readonly projection: ListingProjection }
	/** Before stage 9 only. `rows`: what posting the message wrote, for the turn's meter. */
	| {
			readonly id: string;
			readonly kind: 'turn';
			readonly messageId: string;
			readonly rows: number;
	  }
	/** A granted action, to hand to the consumer. `rows`: what the grant wrote. */
	| {
			readonly id: string;
			readonly kind: 'action';
			readonly actionId: string;
			readonly rows: number;
	  };

export type { Settled };

/** What goes into the item table on top of the draft: who made the row, where, and when. */
interface ItemInsert {
	readonly id: string;
	readonly draft: ItemDraft;
	readonly externalId: string | null;
	readonly receivedAt: number;
	readonly causeId: string | null;
	readonly seq: number | null;
	readonly status: string | null;
	readonly reason?: string | null;
	readonly receiptId: string;
}

function toProfile(row: ProfileRow): AgentProfile {
	return {
		agentId: row.agent_id,
		address: addressOf(row.agent_id),
		name: row.name,
		purpose: row.purpose,
		version: row.version,
		discoverable: row.discoverable === 1,
		bornAt: new Date(row.born_at)
	};
}

function toReceipt(row: ReceiptRow): Receipt {
	return {
		id: row.id,
		actor: row.actor,
		verb: row.verb as Receipt['verb'],
		target: row.target,
		targetVersion: row.target_version,
		result: row.result as Receipt['result'],
		contentHash: row.content_hash,
		occurredAt: new Date(row.occurred_at),
		causeId: row.cause_id,
		rootCauseId: row.root_cause_id,
		depth: row.depth,
		witness: row.witness as Receipt['witness'],
		signature: row.signature,
		...(row.action_id ? { actionId: row.action_id } : {})
	};
}

function json<T>(text: string | null): T | null {
	return text ? (JSON.parse(text) as T) : null;
}

function toAction(row: ActionRow): Action {
	return {
		id: row.id,
		messageId: row.message_id,
		initiator: row.initiator as Action['initiator'],
		tool: row.tool as RecordedTool,
		destination: row.destination as PlaceKey | null,
		visibility: row.visibility as ForumVisibility | null,
		input: JSON.parse(row.input) as ActionInput,
		inputHash: row.input_hash,
		tainted: row.tainted === 1,
		status: row.status as ActionStatus,
		reason: row.reason as ActionReason | null,
		result: json<ActionResult>(row.result),
		receiptId: row.receipt_id,
		createdAt: new Date(row.created_at),
		updatedAt: new Date(row.updated_at),
		cites: citesOf(row.cites ?? null)
	};
}

/** An action's `cites` as stored (home migration 12): at most `citesPerAction`, [] for none. */
function citesOf(text: string | null): CitedRead[] {
	if (!text) return [];
	try {
		const list = JSON.parse(text) as unknown;
		if (!Array.isArray(list)) return [];
		return list
			.filter(
				(read): read is CitedRead =>
					typeof read === 'object' &&
					read !== null &&
					Number.isSafeInteger((read as CitedRead).id) &&
					typeof (read as CitedRead).address === 'string' &&
					Number.isSafeInteger((read as CitedRead).version) &&
					typeof (read as CitedRead).readAt === 'string'
			)
			.slice(0, turnToolRules.citesPerAction);
	} catch {
		return [];
	}
}

/** What `propose` stores in `cites`: the newest `citesPerAction` reads, or null for none. */
function citesValue(cites: readonly CitedRead[] | undefined): string | null {
	if (!cites || cites.length === 0) return null;
	return JSON.stringify(
		cites.slice(0, turnToolRules.citesPerAction).map(({ id, address, version, readAt }) => ({
			id,
			address,
			version,
			readAt
		}))
	);
}

/** A turn's recall summary as a reply's `meta.recall` keeps it: at most 12 calls and 12 reads. */
function recallMetaOf(recall: TurnRecall | null | undefined): TurnRecall | null {
	if (!recall) return null;
	return {
		steps: recall.steps,
		calls: recall.calls.slice(0, turnToolRules.recallCalls),
		reads: recall.reads.slice(0, turnToolRules.recallCalls)
	};
}

function toApproval(row: ApprovalRow): Approval {
	return {
		id: row.id,
		actionId: row.action_id,
		reason: row.reason as ApprovalReason,
		status: row.status as ApprovalStatus,
		requestedAt: new Date(row.requested_at),
		resolvedBy: row.resolved_by as Approval['resolvedBy'],
		resolvedAt: row.resolved_at === null ? null : new Date(row.resolved_at),
		receiptId: row.receipt_id
	};
}

/** An approval as the activity shows it, from its row and its action's: no read of its own. */
function toApprovalView(
	row: ApprovalRow,
	action: Pick<
		ActionRow,
		'id' | 'tool' | 'destination' | 'initiator' | 'input' | 'tainted' | 'cites'
	>
): ApprovalView {
	const input = JSON.parse(action.input) as ActionInput;
	return {
		id: row.id,
		status: row.status as ApprovalStatus,
		reason: row.reason as ApprovalReason,
		tainted: action.tainted === 1,
		action: {
			id: action.id,
			tool: action.tool as RecordedTool,
			summary: actionSummary({ input, destination: action.destination as PlaceKey | null }),
			destination: action.destination,
			initiator: action.initiator,
			cites: citesOf(action.cites ?? null)
		},
		requestedAt: new Date(row.requested_at),
		resolvedBy: row.resolved_by,
		resolvedAt: row.resolved_at === null ? null : new Date(row.resolved_at)
	};
}

/** The text of an inbox item as a turn reads it: subject first, and never more than a turn holds. */
function partText(row: Pick<ItemRow, 'subject' | 'body'>): string {
	return cut(row.subject ? `Subject: ${row.subject}\n\n${row.body}` : row.body);
}

/** Never more of one part than a turn holds. */
function cut(text: string): string {
	return text.length > partMax ? `${text.slice(0, partMax - 1)}…` : text;
}

/** Characters of one item a turn reads. A long email is cut; the inbox keeps all of it. */
const partMax = 8000;

type AddressRow = {
	id: string;
	local_part: string;
	given_to: string;
	label: string | null;
	accept: string;
	sender: string | null;
	until: number | null;
	issued_at: number;
	revoked_at: number | null;
	receipt_id: string;
};

function toAddress(row: AddressRow): IssuedAddress {
	const policy: MailPolicy =
		row.accept === 'sender' && row.sender
			? { accept: 'sender', sender: row.sender }
			: { accept: 'anyone' };
	return {
		id: row.id,
		localPart: row.local_part,
		givenTo: row.given_to,
		label: row.label,
		policy,
		until: row.until === null ? null : new Date(row.until),
		issuedAt: new Date(row.issued_at),
		revokedAt: row.revoked_at === null ? null : new Date(row.revoked_at)
	};
}

/** The hashed content of an issued address: what was given, to whom, on what terms. */
function grantOf(issue: AddressIssue): string {
	return JSON.stringify({
		localPart: issue.localPart,
		givenTo: issue.givenTo,
		policy: issue.policy,
		until: issue.until?.toISOString() ?? null
	});
}

async function sha256(value: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return `sha256:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** The hashed content of an ownership record. */
function ownershipOf(owner: HomeOwner): string {
	return JSON.stringify({
		organizationId: owner.organizationId,
		bornBy: owner.bornBy,
		jurisdiction: owner.jurisdiction
	});
}

/**
 * A chat item's draft: the conversation is one locale, and a chat message has no subject or files.
 * `tainted` marks a reply written by a tainted turn, so a later turn that reads it is tainted too.
 * `answering` marks a reply to a mail or a webhook with where the instruction came from (stage 7).
 */
function chatDraft(
	author: string,
	trust: Trust,
	body: string,
	contentHash: string,
	tainted = false,
	answering: MessageAnswering | null = null,
	actionId: string | null = null,
	recall: TurnRecall | null = null
): ItemDraft {
	// `actionId` marks an action's reply (recall R1): the item extraction reads as the action's own.
	// `recall` is the turn's recall summary (R2): what its loop looked up, in the reply's own row.
	const meta = {
		...(tainted ? { tainted: true } : {}),
		...(answering ? { answering } : {}),
		...(actionId ? { actionId } : {}),
		...(recall ? { recall } : {})
	};
	return {
		channel: 'chat',
		locale: chatLocale,
		author,
		trust,
		subject: null,
		body,
		contentHash,
		externalId: null,
		attachments: [],
		meta: Object.keys(meta).length > 0 ? meta : null,
		edges: []
	};
}

const settledActions: readonly ActionStatus[] = ['completed', 'refused', 'failed'];

/**
 * What committed writes changed that a live socket shows (agents stage 8): each chat message a
 * write gave a new place in the feed, in feed order, and each approval it created or changed.
 */
export interface Published {
	readonly messages: readonly Message[];
	readonly approvals: readonly ApprovalView[];
}

/**
 * The most the publish queue holds. The home empties it at the end of every call that writes, so it
 * never holds more than one call's changes; the bound is for a store nothing empties (a test).
 */
const publishedMax = 256;

/** What a turn reads, as the store knows it: `live` is the home's to add (it holds the sockets). */
export type StoredTurnContext = Omit<TurnContext, 'live'>;

/**
 * What a live socket opening from a feed cursor is sent first (agents stage 8): the feed's head,
 * and the changes since the cursor. `complete: false` means more than `liveRules.catchUpMax`
 * changed: none are sent, and the client reloads from `latest`.
 */
export interface CatchUp {
	readonly head: string;
	readonly changes: readonly Message[];
	readonly complete: boolean;
}

type RefusalReason = Extract<Gate, { decision: 'refused' }>['reason'];

export class AgentStore {
	/** Every statement goes through here, so the rows it wrote are counted for the meters. */
	private readonly sql: Sql;
	private written = 0;
	/** Rows read through this store (the platform's `rowsRead`; 0 where a stand-in has none). */
	private readCount = 0;
	/**
	 * The newest item `n` (recall R2: every answer's lag). Every item is stored by `insertItem`, which
	 * sets it; null until first read, and again after a transaction that threw or a migration.
	 */
	private newestN: number | null = null;
	/** `legacy_items_through`, read once. Null until read, and again after a migration. */
	private legacyThrough: number | null = null;
	/**
	 * The turn watermark (stage 9): the `n` of the last chat item the alarm has passed. In memory
	 * only; null after a cold start until `recoverTurnPosition` reads it back from the item table.
	 */
	private turnPosition: number | null = null;
	/**
	 * Rows each stored message's `post` wrote, until the alarm hands it on with them; and the rows the
	 * alarm wrote marking it `thinking`, until the first `turnContext` reports them. Counted, never
	 * estimated. An eviction in between loses them from the meter only.
	 */
	private readonly postRows = new Map<string, number>();
	private readonly alarmRows = new Map<string, number>();
	/**
	 * Which Queue attempt is running each message's turn (stage 9). The watermark sends a message
	 * again when the object died between the send and the mark, and the two deliveries can overlap.
	 * A delivery at the same or an earlier attempt than the one running finds nothing to do, so the
	 * model is called once; the Queue's retry of a delivery that died is a later attempt, and runs.
	 * In memory only, like the watermark: after an eviction a duplicate is caught at `propose`, as in
	 * stage 6.
	 */
	private readonly turnClaims = new Map<string, number>();
	/**
	 * The arrival watermark (stage 7): the `n` of the last item the alarm has passed, chat included
	 * (scan-budget.md, fix 2). In memory only, like the turn watermark; null after a cold start until
	 * `recoverArrivalPosition` reads it back. `arriveRows` holds what each turn-starting arrival
	 * wrote, for its turn's meter.
	 */
	private arrivalPosition: number | null = null;
	private readonly arriveRows = new Map<string, number>();
	/**
	 * Publish after commit (agents stage 8). A write stages each chat row it gives a `seq`, and each
	 * approval it creates or changes, while its transaction runs; they join `published` only once
	 * the transaction has returned, so nothing uncommitted is ever shown. The home takes the queue
	 * at the end of the call and sends it to its sockets. In memory only: a frame lost to a crash is
	 * recovered by the client's catch-up from its cursor.
	 */
	private staged: { messages: Message[]; approvals: ApprovalView[] } | null = null;
	private published: { messages: Message[]; approvals: ApprovalView[] } = {
		messages: [],
		approvals: []
	};
	/** The agent this home is, once any call has read the profile: it never changes. */
	private knownAgentId: string | null = null;
	/** Recall's SQL (R1): the extraction consumer's read and write, and the recall reads. */
	private readonly recall: RecallStore;
	/** The recall tools' answers, read pointers, and the cause chain (R2). */
	private readonly answers: RecallAnswers;
	private readonly storage: AgentStorage;

	constructor(
		storage: AgentStorage,
		// Time-ordered and monotonic, so receipts written in the same millisecond still read in order.
		private readonly newId: () => string = monotonicIds(),
		// Every place id is a UUID. Allocated here for a forum an action creates.
		private readonly newPlaceId: () => string = () => crypto.randomUUID()
	) {
		const exec = <T extends Record<string, SqlStorageValue>>(
			query: string,
			...bindings: SqlValue[]
		) => {
			const cursor = storage.sql.exec<T>(query, ...bindings);
			const rows = cursor.toArray();
			this.written += cursor.rowsWritten ?? 0;
			this.readCount += cursor.rowsRead ?? 0;
			return { toArray: () => rows };
		};
		this.sql = { exec };
		// Every transaction goes through here, so what it staged is published only if it committed.
		this.storage = {
			sql: storage.sql,
			transactionSync: <T>(closure: () => T): T => {
				if (this.staged) return storage.transactionSync(closure);
				const staged = { messages: [] as Message[], approvals: [] as ApprovalView[] };
				this.staged = staged;
				let result: T;
				try {
					result = storage.transactionSync(closure);
				} catch (error) {
					this.newestN = null;
					this.recall.forget();
					throw error;
				} finally {
					this.staged = null;
				}
				this.enqueue(staged);
				return result;
			}
		};
		this.recall = new RecallStore({
			sql: this.sql,
			transaction: (closure) => this.storage.transactionSync(closure),
			written: () => this.written,
			read: () => this.readCount,
			profile: () => this.profileRow(),
			meta: (key) => this.metaValue(key),
			raw: (key) =>
				this.sql
					.exec<{ value: SqlStorageValue }>(`SELECT value FROM meta WHERE key = ?`, key)
					.toArray()[0]?.value,
			setRaw: (key, value) => this.setMeta(key, value)
		});
		this.answers = new RecallAnswers(
			{
				sql: this.sql,
				transaction: (closure) => this.storage.transactionSync(closure),
				written: () => this.written,
				read: () => this.readCount,
				profile: () => this.profileRow(),
				meta: (key) => this.metaValue(key),
				raw: () => undefined,
				setRaw: () => {}
			},
			this.recall,
			{
				hookLabel: (author) => this.hookOf(author)?.given_to ?? null,
				agentId: () => this.agentId(),
				newest: () => this.newestItem()
			}
		);
	}

	private enqueue(staged: Published): void {
		if (staged.messages.length === 0 && staged.approvals.length === 0) return;
		this.published.messages.push(...staged.messages);
		this.published.approvals.push(...staged.approvals);
		const over = (list: unknown[]) => list.splice(0, Math.max(0, list.length - publishedMax));
		over(this.published.messages);
		over(this.published.approvals);
	}

	/** What committed since the last call, oldest first; empties the queue. Runs no SQL. */
	takePublished(): Published {
		const taken = this.published;
		this.published = { messages: [], approvals: [] };
		return taken;
	}

	/**
	 * Stages a chat row the running transaction gave a new `seq`. A row with no place in the feed (an
	 * arrival) is never a message, and is never staged.
	 */
	private stageMessage(row: ItemRow): void {
		if (!this.staged || row.channel !== 'chat' || row.seq === null) return;
		const agentId = this.agentId();
		if (agentId) this.staged.messages.push(toMessage(row, agentId));
	}

	/** Stages an approval the running transaction created or changed, from rows it already holds. */
	private stageApproval(row: ApprovalRow, action: ActionRow): void {
		this.staged?.approvals.push(toApprovalView(row, action));
	}

	/** This home's agent id, from the profile read once. Null: never born. */
	private agentId(): string | null {
		return this.knownAgentId ?? this.profileRow()?.agent_id ?? null;
	}

	/** Rows written through this store since it was made. A call's meter is the difference. */
	get rowsWritten(): number {
		return this.written;
	}

	/** What the home wrote since `from` (a `rowsWritten` reading), and its size now. */
	meterSince(from: number): HomeMeter {
		return {
			rowsWritten: this.written - from,
			databaseSize: this.storage.sql.databaseSize ?? 0
		};
	}

	/**
	 * Brings the schema up to date. Safe to run on every construction. `through` stops early, so a
	 * test can build a home as an older release left it.
	 */
	migrate(through = migrations.length): void {
		const sql = this.sql;
		sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)');
		const current = this.metaValue('schema_version');

		for (let version = current + 1; version <= through; version++) {
			this.storage.transactionSync(() => {
				for (const step of migrations[version - 1]) {
					if (typeof step === 'string') sql.exec(step);
					else step(sql);
				}
				this.setMeta('schema_version', version);
			});
		}
		this.legacyThrough = null;
		this.newestN = null;
		this.recall.forget();
	}

	/** The newest item `n`: one read of the end of the rowid, then kept. */
	private newestItem(): number {
		if (this.newestN === null) {
			const [{ newest }] = this.sql
				.exec<{ newest: number | null }>(`SELECT MAX(n) AS newest FROM item`)
				.toArray();
			this.newestN = Number(newest ?? 0);
		}
		return this.newestN;
	}

	private metaValue(key: string): number {
		return (
			this.sql.exec<{ value: number }>(`SELECT value FROM meta WHERE key = ?`, key).toArray()[0]
				?.value ?? 0
		);
	}

	private setMeta(key: string, value: number | string): void {
		if (key === recallMeta.extractedThrough || key === recallMeta.settings) this.recall?.forget();
		this.sql.exec(
			`INSERT INTO meta (key, value) VALUES (?, ?)
			 ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
			key,
			value
		);
	}

	/**
	 * Whether this home was ever born. Reads only the schema, so asking writes nothing: a name that
	 * was never born must store nothing (`scale.md` rule 11). A home from before schema versioning
	 * has a profile table and no meta table, so either counts.
	 */
	isBorn(): boolean {
		return (
			this.sql
				.exec<{ name: string }>(
					`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('meta', 'profile') LIMIT 1`
				)
				.toArray().length > 0
		);
	}

	/**
	 * Brings a born home up to date and says whether it was born. An unborn home is left untouched,
	 * so every read on it answers from nothing, at no write cost.
	 */
	wake(): boolean {
		if (!this.isBorn()) return false;
		this.migrate();
		return true;
	}

	/**
	 * Who owns this home. Null: never born. `unowned`: born before stage 4 and not yet adopted.
	 */
	owner(): HomeOwner | 'unowned' | null {
		const row = this.profileRow();
		if (!row) return null;
		if (!row.organization_id || !row.born_by) return 'unowned';
		return {
			organizationId: row.organization_id,
			bornBy: row.born_by,
			jurisdiction: (row.jurisdiction as Jurisdiction) ?? null
		};
	}

	/**
	 * Records the owner of a home born before stage 4, from the directory, with a `grant` receipt on
	 * `agent:<id>/owner`. Fills an empty owner only: a home that has one keeps it, and the answer is
	 * null (nothing written). Null too when the home was never born.
	 */
	async adopt(owner: HomeOwner, at: Date): Promise<Receipt | null> {
		const row = this.profileRow();
		if (!row || this.owner() !== 'unowned') return null;
		const receipt = chainReceipt(
			{
				actor: adoptionActor,
				verb: 'grant',
				target: `${addressOf(row.agent_id)}/owner`,
				targetVersion: 1,
				result: 'ok',
				contentHash: await sha256(ownershipOf(owner))
			},
			{ id: this.newId(), occurredAt: at, cause: null }
		);
		this.storage.transactionSync(() => {
			this.insertReceipt(receipt);
			this.sql.exec(
				`UPDATE profile SET organization_id = ?, born_by = ?, jurisdiction = ?`,
				owner.organizationId,
				owner.bornBy,
				owner.jurisdiction
			);
			// The owner is an always-hub from now on (recall): 1 row if they were already seen.
			this.sql.exec(`UPDATE entity SET hub = 1 WHERE key = ? AND hub = 0`, owner.bornBy);
		});
		return receipt;
	}

	private profileRow(): ProfileRow | undefined {
		const row = this.sql.exec<ProfileRow>('SELECT * FROM profile LIMIT 1').toArray()[0];
		if (row) this.knownAgentId = row.agent_id;
		return row;
	}

	private insertReceipt(receipt: Receipt): void {
		this.sql.exec(
			`INSERT INTO receipt (id, actor, verb, target, target_version, result, content_hash,
			 occurred_at, cause_id, root_cause_id, depth, witness, signature, action_id)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			receipt.id,
			receipt.actor,
			receipt.verb,
			receipt.target,
			receipt.targetVersion,
			receipt.result,
			receipt.contentHash,
			receipt.occurredAt.getTime(),
			receipt.causeId,
			receipt.rootCauseId,
			receipt.depth,
			receipt.witness,
			receipt.signature,
			receipt.actionId ?? null
		);
	}

	async birth(birth: HomeBirth): Promise<Receipt> {
		// Birth is the one write that may create the schema (`wake` never does for an unborn home).
		this.migrate();
		const sql = this.sql;
		const existing = this.profileRow();
		if (existing) {
			if (existing.agent_id !== birth.agentId) {
				throw new Error('This home already belongs to another agent.');
			}
			// A retried birth: answer with the receipt already written, never a second one.
			const first = this.birthReceipt(birth.agentId);
			if (first) return toReceipt(first);
		}

		const draft: ReceiptDraft = {
			actor: birth.actor,
			verb: 'create',
			target: addressOf(birth.agentId),
			targetVersion: 1,
			result: 'ok',
			contentHash: await sha256(constitutionOf(birth))
		};
		const receipt = chainReceipt(draft, {
			id: this.newId(),
			occurredAt: birth.bornAt,
			cause: null
		});

		const grant = await this.grantReceipt(birth.agentId, birth.ownerAddress, receipt);

		// All or nothing: a home with a profile but no birth receipt would be an agent with no account
		// of how it came to exist, and one with no owner's address could not be written to.
		this.storage.transactionSync(() => {
			if (!existing) {
				sql.exec(
					`INSERT INTO profile (agent_id, name, purpose, version, born_at, updated_at,
					 organization_id, born_by, jurisdiction) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`,
					birth.agentId,
					birth.name,
					birth.purpose,
					birth.bornAt.getTime(),
					birth.bornAt.getTime(),
					birth.owner.organizationId,
					birth.owner.bornBy,
					birth.owner.jurisdiction
				);
			}
			this.insertReceipt(receipt);
			this.insertAddress(birth.ownerAddress, grant);
		});

		return receipt;
	}

	/** The `grant` receipt for an issued address, caused by `cause` when issued as part of another act. */
	private async grantReceipt(
		agentId: string,
		issue: AddressIssue,
		cause: Receipt | null
	): Promise<Receipt> {
		return chainReceipt(
			{
				actor: issue.actor,
				verb: 'grant',
				target: addressTarget(agentId, issue.id),
				targetVersion: 1,
				result: 'ok',
				contentHash: await sha256(grantOf(issue))
			},
			{ id: this.newId(), occurredAt: issue.at, cause }
		);
	}

	/** Writes the address and its receipt. Must run inside the caller's transaction. */
	private insertAddress(issue: AddressIssue, receipt: Receipt): void {
		this.insertReceipt(receipt);
		this.sql.exec(
			`INSERT INTO mail_address (id, local_part, given_to, label, accept, sender, until, issued_at,
			 revoked_at, receipt_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
			issue.id,
			issue.localPart,
			issue.givenTo,
			issue.label,
			issue.policy.accept,
			issue.policy.accept === 'sender' ? issue.policy.sender : null,
			issue.until?.getTime() ?? null,
			issue.at.getTime(),
			receipt.id
		);
	}

	private addressRow(id: string): AddressRow | undefined {
		return this.sql.exec<AddressRow>(`SELECT * FROM mail_address WHERE id = ?`, id).toArray()[0];
	}

	/** Records an issued address with its `grant` receipt. A repeat of the same id returns the first. */
	async issueAddress(
		issue: AddressIssue
	): Promise<{ address: IssuedAddress; receipt: Receipt } | null> {
		const profile = this.profileRow();
		if (!profile) return null;
		const existing = this.addressRow(issue.id);
		if (existing) {
			const receipt = this.receiptRow(existing.receipt_id);
			if (receipt) return { address: toAddress(existing), receipt: toReceipt(receipt) };
		}
		const receipt = await this.grantReceipt(profile.agent_id, issue, null);
		this.storage.transactionSync(() => this.insertAddress(issue, receipt));
		return { address: toAddress(this.addressRow(issue.id)!), receipt };
	}

	address(id: string): IssuedAddress | null {
		const row = this.addressRow(id);
		return row ? toAddress(row) : null;
	}

	/** Every issued address, revoked ones included, newest first. */
	addresses(cursor: string | null, limit: number): Page<IssuedAddress> {
		const after = decodeCursor(cursor);
		const rows = after
			? this.sql
					.exec<AddressRow>(
						`SELECT * FROM mail_address WHERE issued_at < ? OR (issued_at = ? AND id < ?)
						 ORDER BY issued_at DESC, id DESC LIMIT ?`,
						after.at.getTime(),
						after.at.getTime(),
						after.id,
						limit + 1
					)
					.toArray()
			: this.sql
					.exec<AddressRow>(
						'SELECT * FROM mail_address ORDER BY issued_at DESC, id DESC LIMIT ?',
						limit + 1
					)
					.toArray();
		return pageFrom(rows.map(toAddress), limit, (address) => ({
			at: address.issuedAt,
			id: address.id
		}));
	}

	/**
	 * Takes an address back at once, with a `revoke` receipt. Revoking a revoked address changes
	 * nothing and answers with no new receipt. Null when there is no such address.
	 */
	async revokeAddress(
		id: string,
		change: { actor: string; at: Date }
	): Promise<{ address: IssuedAddress; receipt: Receipt | null } | null> {
		const profile = this.profileRow();
		const row = this.addressRow(id);
		if (!profile || !row) return null;
		if (row.revoked_at !== null) return { address: toAddress(row), receipt: null };

		const receipt = chainReceipt(
			{
				actor: change.actor,
				verb: 'revoke',
				target: addressTarget(profile.agent_id, id),
				targetVersion: 2,
				result: 'ok',
				contentHash: await sha256(
					grantOf({ ...toAddress(row), id, actor: change.actor, at: change.at })
				)
			},
			{ id: this.newId(), occurredAt: change.at, cause: null }
		);
		this.storage.transactionSync(() => {
			this.insertReceipt(receipt);
			this.sql.exec(`UPDATE mail_address SET revoked_at = ? WHERE id = ?`, change.at.getTime(), id);
		});
		return { address: toAddress(this.addressRow(id)!), receipt };
	}

	profile(): AgentProfile | null {
		const row = this.profileRow();
		return row ? toProfile(row) : null;
	}

	/**
	 * Applies the change, bumps the version, writes the `update` receipt, and queues the directory
	 * projection, all in one transaction. Null when the home was never born.
	 */
	async amend(change: HomeAmendment): Promise<{ profile: AgentProfile; receipt: Receipt } | null> {
		const row = this.profileRow();
		if (!row) return null;

		const before = toProfile(row);
		const after: AgentProfile = {
			...before,
			name: change.amendment.name ?? before.name,
			purpose: change.amendment.purpose ?? before.purpose,
			discoverable: change.amendment.discoverable ?? before.discoverable,
			version: before.version + 1
		};
		const receipt = chainReceipt(
			{
				actor: change.actor,
				verb: 'update',
				target: after.address,
				targetVersion: after.version,
				result: 'ok',
				contentHash: await sha256(constitutionOf(after))
			},
			{ id: this.newId(), occurredAt: change.at, cause: null }
		);
		const projection: ListingProjection = {
			agentId: after.agentId,
			name: after.name,
			purpose: after.purpose,
			version: after.version
		};

		const sql = this.sql;
		this.storage.transactionSync(() => {
			sql.exec(
				`UPDATE profile SET name = ?, purpose = ?, discoverable = ?, version = ?, updated_at = ?`,
				after.name,
				after.purpose,
				after.discoverable ? 1 : 0,
				after.version,
				change.at.getTime()
			);
			this.insertReceipt(receipt);
			sql.exec(
				`INSERT INTO outbox (id, kind, payload, created_at) VALUES (?, 'listing', ?, ?)`,
				this.newId(),
				JSON.stringify(projection),
				change.at.getTime()
			);
		});

		return { profile: after, receipt };
	}

	trail(cursor: string | null, limit: number): Page<Receipt> {
		const after = decodeCursor(cursor);
		const rows = after
			? this.sql
					.exec<ReceiptRow>(
						`SELECT * FROM receipt WHERE occurred_at < ? OR (occurred_at = ? AND id < ?)
						 ORDER BY occurred_at DESC, id DESC LIMIT ?`,
						after.at.getTime(),
						after.at.getTime(),
						after.id,
						limit + 1
					)
					.toArray()
			: this.sql
					.exec<ReceiptRow>(
						'SELECT * FROM receipt ORDER BY occurred_at DESC, id DESC LIMIT ?',
						limit + 1
					)
					.toArray();
		return pageFrom(rows.map(toReceipt), limit, (receipt) => ({
			at: receipt.occurredAt,
			id: receipt.id
		}));
	}

	/** Oldest first. A home has at most a handful pending, but the read is bounded all the same. */
	pending(limit = 50): OutboxItem[] {
		return this.sql
			.exec<OutboxRow>(
				'SELECT id, kind, payload FROM outbox ORDER BY created_at, id LIMIT ?',
				limit
			)
			.toArray()
			.flatMap((row): OutboxItem[] => {
				if (row.kind === 'listing') {
					return [
						{
							id: row.id,
							kind: 'listing',
							projection: JSON.parse(row.payload) as ListingProjection
						}
					];
				}
				if (row.kind === 'turn') {
					const { messageId, rows } = JSON.parse(row.payload) as {
						messageId: string;
						rows?: number;
					};
					return [{ id: row.id, kind: 'turn', messageId, rows: rows ?? 0 }];
				}
				if (row.kind === 'action') {
					const { actionId, rows } = JSON.parse(row.payload) as { actionId: string; rows?: number };
					return [{ id: row.id, kind: 'action', actionId, rows: rows ?? 0 }];
				}
				return [];
			});
	}

	private itemRow(id: string): ItemRow | undefined {
		return this.sql.exec<ItemRow>(`SELECT ${itemColumns} FROM item WHERE id = ?`, id).toArray()[0];
	}

	/**
	 * What the home will answer a turn for (stage 7): a chat item (`channel = 'chat'`; callers refuse
	 * the agent's own), or an arrival that starts or was refused a turn (`channel <> 'chat' AND status
	 * IS NOT NULL`). Anything else in the inbox is not a turn root.
	 */
	private turnRoot(id: string): ItemRow | undefined {
		const row = this.itemRow(id);
		if (!row) return undefined;
		return row.channel === 'chat' || row.status !== null ? row : undefined;
	}

	private receiptRow(id: string): ReceiptRow | undefined {
		return this.sql
			.exec<ReceiptRow>(`SELECT ${receiptColumns} FROM receipt WHERE id = ?`, id)
			.toArray()[0];
	}

	/** The next position in the chat change feed. One read of the end of the partial `seq` index. */
	private nextSeq(): number {
		return (
			this.sql
				.exec<{
					next: number;
				}>(`SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM item WHERE channel = 'chat'`)
				.toArray()[0]?.next ?? 1
		);
	}

	/**
	 * Writes one item with its structural graph: the item row (whose author, locale, and cause
	 * columns are its `from`, `in-locale`, and `caused-by` edges), one edge row per explicit edge, and
	 * one entity upsert per canonical key it names. Must run inside the caller's transaction, after
	 * the item's receipt.
	 */
	private insertItem(insert: ItemInsert): ItemRow {
		const { draft } = insert;
		const row: ItemRow = {
			n: 0,
			id: insert.id,
			channel: draft.channel,
			locale: draft.locale,
			author: draft.author,
			trust: draft.trust,
			subject: draft.subject,
			body: draft.body,
			content_hash: draft.contentHash,
			external_id: insert.externalId,
			attachments: draft.attachments.length > 0 ? JSON.stringify(draft.attachments) : null,
			meta: draft.meta ? JSON.stringify(draft.meta) : null,
			received_at: insert.receivedAt,
			cause_id: insert.causeId,
			seq: insert.seq,
			status: insert.status,
			reason: insert.reason ?? null,
			receipt_id: insert.receiptId
		};
		const sql = this.sql;
		const [{ n }] = sql
			.exec<{ n: number }>(
				`INSERT INTO item (id, channel, locale, author, trust, subject, body, content_hash,
				 external_id, attachments, meta, received_at, cause_id, seq, status, reason, receipt_id)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING n`,
				row.id,
				row.channel,
				row.locale,
				row.author,
				row.trust,
				row.subject,
				row.body,
				row.content_hash,
				row.external_id,
				row.attachments,
				row.meta,
				row.received_at,
				row.cause_id,
				row.seq,
				row.status,
				row.reason,
				row.receipt_id
			)
			.toArray();

		const edges = uniqueEdges(draft.edges);
		for (const edge of edges) {
			sql.exec(
				`INSERT OR IGNORE INTO edge (from_key, kind, to_key, item_id, created_at)
				 VALUES (?, ?, ?, ?, ?)`,
				itemKey(row.id),
				edge.kind,
				edge.to,
				row.id,
				row.received_at
			);
		}

		// Entities are the nodes people and places become. A reply-to target names another message,
		// not a node, so it isn't one. Written on first sight, and again only for a label it did not
		// have or a changed one: a known key with the same label (or none) writes 0 rows (stage 9).
		// `last_seen` and `items` stay as first written; `item()` computes them from the indexes.
		// Recall (home migration 11) gives a node its id later, when it first names it, so a first
		// sight here still writes 1 row.
		for (const [key, label] of entityLabels(draft, edges)) {
			sql.exec(
				`INSERT INTO entity (key, label, first_seen, last_seen, items, label_by)
				 VALUES (?, ?, ?, ?, 1, ?)
				 ON CONFLICT (key) DO UPDATE SET label = excluded.label, label_by = excluded.label_by
				 WHERE excluded.label IS NOT NULL AND excluded.label IS NOT label`,
				key,
				label,
				row.received_at,
				row.received_at,
				// Rule 5d: who wrote the label (recall R2 quotes it as theirs).
				label === null ? null : labelByOf(row)
			);
		}
		const stored = { ...row, n };
		this.newestN = n;
		this.stageMessage(stored);
		return stored;
	}

	/**
	 * When an entity was last named and by how many items, read from what the item table already
	 * indexes: author (`item_author_idx`), locale (`item_locale_idx`), and explicit edges other than
	 * `reply-to` (`edge_to_idx`), and never by walking them all (scan-budget.md, fix 4). Last seen is
	 * the newest entry of each: the newest item by author and by locale, and the newest edge of each
	 * kind that names the key. The count takes at most one more than `entityItemsCounted` from each,
	 * and `UNION` counts an item once however many roles it names the key in, as stage 6's counters
	 * did; so it is exact up to the cap, and one more means "more than that".
	 */
	private entitySeen(key: string): { lastSeen: number; items: number } {
		const take = inboxRules.entityItemsCounted + 1;
		// The kinds of edge that name the key, one index probe each (a skip-scan of `edge_to_idx`).
		const kinds = this.sql
			.exec<{ kind: string }>(
				`WITH RECURSIVE k(kind) AS (
					SELECT (SELECT MIN(kind) FROM edge WHERE to_key = ?)
					UNION ALL SELECT (SELECT MIN(kind) FROM edge WHERE to_key = ? AND kind > k.kind)
					FROM k WHERE k.kind IS NOT NULL
				)
				SELECT kind FROM k WHERE kind IS NOT NULL AND kind <> 'reply-to'`,
				key,
				key
			)
			.toArray()
			.map((row) => row.kind);

		const newestEdges = kinds.map(
			() => `UNION ALL SELECT (SELECT MAX(created_at) FROM edge WHERE to_key = ? AND kind = ?)`
		);
		const edgeItems = kinds.map(
			() =>
				`UNION SELECT n FROM (SELECT i.n FROM edge e JOIN item i ON i.id = e.item_id
				 WHERE e.to_key = ? AND e.kind = ? LIMIT ${take})`
		);
		const byKind = kinds.flatMap((kind) => [key, kind]);
		const [seen] = this.sql
			.exec<{ last_seen: number | null; items: number }>(
				`SELECT
					(SELECT MAX(at) FROM (
						SELECT (SELECT received_at FROM item WHERE author = ? ORDER BY n DESC LIMIT 1) AS at
						UNION ALL SELECT (SELECT received_at FROM item WHERE locale = ? ORDER BY n DESC LIMIT 1)
						${newestEdges.join('\n')}
					)) AS last_seen,
					(SELECT COUNT(*) FROM (
						SELECT n FROM (SELECT n FROM item WHERE author = ? ORDER BY n DESC LIMIT ${take})
						UNION SELECT n FROM (SELECT n FROM item WHERE locale = ? ORDER BY n DESC LIMIT ${take})
						${edgeItems.join('\n')}
					)) AS items`,
				key,
				key,
				...byKind,
				key,
				key,
				...byKind
			)
			.toArray();
		return {
			lastSeen: Number(seen?.last_seen ?? 0),
			items: Math.min(Number(seen?.items ?? 0), take)
		};
	}

	/**
	 * Stores the message and its `post` receipt in one transaction. A retry (same author, same
	 * clientId, same body) returns the original pair and writes nothing; 'conflict' means the clientId
	 * was used for a different body. Null when the home was never born. The message's id is derived
	 * from its author and clientId, so the retry check is one point read. Nothing is queued: the alarm
	 * finds the message by the turn watermark (stage 9).
	 */
	async post(post: HomePost): Promise<Posted | 'conflict' | null> {
		const profile = this.profileRow();
		if (!profile) return null;

		const contentHash = await sha256(post.draft.body);
		const id = await itemIdOf(post.author, post.draft.clientId);

		// Everything from the retry check to the last insert is synchronous inside one transaction,
		// so two deliveries of the same retry cannot both pass the check.
		return this.storage.transactionSync(() => {
			const start = this.written;
			const existing = this.byRedeliveryKey(id, post.draft.clientId, post.author);
			if (existing) {
				if (existing.channel !== 'chat' || existing.content_hash !== contentHash) return 'conflict';
				const receipt = this.receiptRow(existing.receipt_id);
				if (!receipt) throw new Error('A stored message has lost its receipt.');
				return { message: toMessage(existing, profile.agent_id), receipt: toReceipt(receipt) };
			}

			const receipt = chainReceipt(
				{
					actor: post.author,
					verb: 'post',
					target: messageTarget(profile.agent_id, id),
					targetVersion: 1,
					result: 'ok',
					contentHash
				},
				{ id: this.newId(), occurredAt: post.at, cause: null }
			);
			this.insertReceipt(receipt);
			const row = this.insertItem({
				id,
				draft: chatDraft(post.author, post.trust ?? 'content', post.draft.body, contentHash),
				externalId: post.draft.clientId,
				receivedAt: post.at.getTime(),
				causeId: null,
				seq: this.nextSeq(),
				status: 'delivered',
				receiptId: receipt.id
			});
			// The rows this post wrote, counted, for the turn's meter. The alarm hands them on.
			this.postRows.set(id, this.written - start);
			return { message: toMessage(row, profile.agent_id), receipt };
		});
	}

	/**
	 * The item a sender already delivered under this id, if any. `id` is `itemIdOf(author,
	 * externalId)`, so an item stored since home migration 8 is one point read. An item stored before
	 * it kept its old id, and is found through the partial legacy index, whose bound is written into
	 * the query as a literal so the planner can use it. A home born after stage 9 never reads it.
	 */
	private byRedeliveryKey(id: string, externalId: string, author: string): ItemRow | undefined {
		const derived = this.itemRow(id);
		if (derived) return derived;
		const legacy = this.legacyItemsThrough();
		if (legacy <= 0) return undefined;
		return this.sql
			.exec<ItemRow>(
				`SELECT ${itemColumns} FROM item
				 WHERE external_id = ? AND author = ? AND external_id IS NOT NULL AND n <= ${legacy}`,
				externalId,
				author
			)
			.toArray()[0];
	}

	private legacyItemsThrough(): number {
		this.legacyThrough ??= Math.trunc(Number(this.metaValue(legacyItemsKey)));
		return this.legacyThrough;
	}

	/**
	 * Where a feed cursor points, strictly (agents stage 8). No cursor is the start (`seq` 0), and
	 * reads nothing. A cursor is checked against the feed's head (one read of the index's end): one
	 * that is unreadable, the wrong kind, another agent's, or ahead of the head is null, so it can
	 * never replay the conversation. An untagged cursor from before stage 8 passes the same check.
	 */
	private feedPosition(
		after: string | null,
		agentId: string
	): { seq: number; head: number | null } | null {
		const read = readFeedCursor(after, cursorTag(agentId));
		if (!read.ok) return null;
		if (read.seq === null) return { seq: 0, head: null };
		const head = this.nextSeq() - 1;
		return read.seq > head ? null : { seq: read.seq, head };
	}

	/** Chat rows changed after a feed position, oldest change first: one range of the `seq` index. */
	private changesAfter(seq: number, limit: number): ItemRow[] {
		return this.sql
			.exec<ItemRow>(
				`SELECT ${itemColumns} FROM item WHERE channel = 'chat' AND seq > ? ORDER BY seq LIMIT ?`,
				seq,
				limit
			)
			.toArray();
	}

	/**
	 * The change feed after `after`, oldest change first. One range read of the chat `seq` index,
	 * after the cursor's check. `invalid_cursor`: the home never gave that cursor out for this feed.
	 * No cursor is always the start, and never refused.
	 */
	messages(after: null, limit: number): Page<Message>;
	messages(after: string | null, limit: number): Page<Message> | 'invalid_cursor';
	messages(after: string | null, limit: number): Page<Message> | 'invalid_cursor' {
		const agentId = this.agentId();
		if (!agentId) return { items: [], next: null };
		const from = this.feedPosition(after, agentId);
		if (!from) return 'invalid_cursor';
		const rows = this.changesAfter(from.seq, limit + 1);
		const items = rows.slice(0, limit).map((row) => toMessage(row, agentId));
		return { items, next: rows.length > limit ? (items.at(-1)?.cursor ?? null) : null };
	}

	/**
	 * The newest chat messages by arrival, a page at a time, with the feed's head (agents stage 8).
	 * It is `turnParts`'s statement: one range of `item_locale_idx` in the chat locale, which every
	 * chat item has (replies to mail and webhooks included), so a home full of mail is never walked.
	 * Reads `limit + 1` rows, the head, and, for a cursor, the end of the arrival order to check it
	 * against. Writes nothing. `invalid_cursor`: a `before` this conversation never gave out, or one
	 * past the newest item. Null when the home was never born.
	 */
	latest(before: string | null, limit: number): LatestMessages | 'invalid_cursor' | null {
		const agentId = this.agentId();
		if (!agentId) return null;
		const tag = cursorTag(agentId);
		const read = readHistoryCursor(before, tag);
		if (!read.ok) return 'invalid_cursor';
		if (read.n !== null) {
			const top =
				this.sql
					.exec<{ top: number }>(`SELECT COALESCE(MAX(n), 0) + 1 AS top FROM item`)
					.toArray()[0]?.top ?? 1;
			if (read.n >= top) return 'invalid_cursor';
		}
		const take = Math.min(Math.max(1, Math.trunc(limit)), liveRules.historyMax);
		const rows = this.sql
			.exec<ItemRow>(
				`SELECT ${itemColumns} FROM item
				 WHERE locale = ? AND channel = 'chat' AND n < ? ORDER BY n DESC LIMIT ?`,
				chatLocale,
				read.n ?? Number.MAX_SAFE_INTEGER,
				take + 1
			)
			.toArray();
		const page = rows.slice(0, take);
		return {
			items: page.reverse().map((row) => toMessage(row, agentId)),
			older: rows.length > take ? encodeHistory(rows[take - 1].n, tag) : null,
			head: encodeSeq(this.nextSeq() - 1, tag)
		};
	}

	/**
	 * What a live socket opening at `after` starts from (agents stage 8): the feed's head, and the
	 * changes since the cursor, at most `liveRules.catchUpMax`. More than that is `complete: false`
	 * with no changes: the client reloads from `latest` instead of paging forward through everything
	 * it missed (scale rule 1). No cursor sends nothing but the head. Reads the head and at most
	 * `catchUpMax + 1` rows. Null when the home was never born.
	 */
	catchUp(after: string | null): CatchUp | 'invalid_cursor' | null {
		const agentId = this.agentId();
		if (!agentId) return null;
		const tag = cursorTag(agentId);
		const read = readFeedCursor(after, tag);
		if (!read.ok) return 'invalid_cursor';
		const top = this.nextSeq() - 1;
		if (read.seq !== null && read.seq > top) return 'invalid_cursor';
		const head = encodeSeq(top, tag);
		if (read.seq === null) return { head, changes: [], complete: true };
		const rows = this.changesAfter(read.seq, liveRules.catchUpMax + 1);
		if (rows.length > liveRules.catchUpMax) return { head, changes: [], complete: false };
		return { head, changes: rows.map((row) => toMessage(row, agentId)), complete: true };
	}

	/**
	 * Every first read of the agent page, in one synchronous call (agents stage 8): each slice is an
	 * existing read, unchanged, and is the page its own route answers. The same for every member, so
	 * it never reads the legacy hook's secret (`legacyHook`). Writes nothing. Null when the home was
	 * never born.
	 */
	opening(now: Date): AgentOpening | null {
		const profile = this.profile();
		if (!profile) return null;
		const chat = this.latest(null, liveRules.historyDefault);
		if (!chat || chat === 'invalid_cursor') return null;
		return {
			profile,
			chat,
			approvals: this.approvals('pending', null, 50),
			inbox: this.inbox({
				q: null,
				channel: null,
				author: null,
				locale: null,
				before: null,
				limit: 25
			}),
			addresses: this.addresses(null, 50),
			hooks: this.hooks(null, 50, now),
			trail: this.trail(null, 50)
		};
	}

	/**
	 * What `Turns` needs to answer a message. Null when there is nothing left to answer: the message
	 * is gone, already settled, or the agent's own.
	 */
	turnFor(messageId: string, homeRows = 0): Turn | null {
		const profile = this.profileRow();
		const row = this.turnRoot(messageId);
		if (!profile || !row || isSettled(row.status as MessageStatus)) return null;
		if (row.author === addressOf(profile.agent_id)) return null;
		return {
			agentId: profile.agent_id,
			agent: addressOf(profile.agent_id),
			name: profile.name,
			purpose: profile.purpose,
			messageId: row.id,
			author: row.author,
			body: row.body,
			receivedAt: new Date(row.received_at),
			homeRows
		};
	}

	/**
	 * `delivered → thinking`: a chat message with a new place in the feed (2 rows), an arrival by its
	 * status alone (1 row: it has no place in the chat feed). Any other status is left alone. Since
	 * stage 9 this runs after the root was handed on, so it is also the durable mark that it was: the
	 * watermark never sends a root that is no longer `delivered`. The rows it wrote are held for the
	 * first `turnContext` to report.
	 */
	markThinking(messageId: string): void {
		const from = this.written;
		const row = this.turnRoot(messageId);
		if (!row) return;
		this.storage.transactionSync(() => {
			if (row.channel === 'chat') {
				const seq = this.nextSeq();
				this.sql.exec(
					`UPDATE item SET status = 'thinking', seq = ?
					 WHERE id = ? AND channel = 'chat' AND status = 'delivered'`,
					seq,
					messageId
				);
				// The row was read in this same synchronous call, so the update moved it exactly when
				// it was `delivered`. An arrival has no place in the feed, and publishes nothing.
				if (row.status === 'delivered') this.stageMessage({ ...row, status: 'thinking', seq });
			} else {
				this.sql.exec(
					`UPDATE item SET status = 'thinking'
					 WHERE id = ? AND channel <> 'chat' AND status = 'delivered'`,
					messageId
				);
			}
		});
		const rows = this.written - from;
		if (rows > 0) this.alarmRows.set(messageId, (this.alarmRows.get(messageId) ?? 0) + rows);
	}

	/** What `post` wrote for a message, once: the alarm hands it on in the turn message. */
	takePostRows(messageId: string): number {
		const rows = this.postRows.get(messageId) ?? 0;
		this.postRows.delete(messageId);
		return rows;
	}

	/**
	 * The turn watermark's next page: chat items past the position, oldest first, each with whether
	 * it starts a turn (a member's message still `delivered`). One range read of `item_locale_idx`.
	 * After a cold start the position is read back first (`recoverTurnPosition`).
	 */
	turnsPending(
		limit = 50
	): { readonly n: number; readonly id: string; readonly starts: boolean }[] {
		const profile = this.profileRow();
		if (!profile) return [];
		const agent = addressOf(profile.agent_id);
		this.turnPosition ??= this.recoverTurnPosition(agent);
		return this.sql
			.exec<Pick<ItemRow, 'n' | 'id' | 'author' | 'status'>>(
				`SELECT n, id, author, status FROM item
				 WHERE locale = ? AND n > ? AND channel = 'chat' ORDER BY n LIMIT ?`,
				chatLocale,
				this.turnPosition,
				limit
			)
			.toArray()
			.map((row) => ({
				n: row.n,
				id: row.id,
				starts: row.author !== agent && row.status === 'delivered'
			}));
	}

	/** Moves the turn watermark past `n`, once the item there was handed on or skipped. */
	passedTurn(n: number): void {
		if (n > (this.turnPosition ?? 0)) this.turnPosition = n;
	}

	/**
	 * Whether the newest member's chat message is still waiting to be handed on, so a woken home arms
	 * its alarm. Reads back from the newest chat item past the agent's own replies: a row or two.
	 */
	turnWaiting(): boolean {
		const profile = this.profileRow();
		if (!profile) return false;
		const agent = addressOf(profile.agent_id);
		for (const row of this.chatDescending()) {
			if (row.author !== agent) return row.status === 'delivered';
		}
		return false;
	}

	/**
	 * Where the watermark stands after a cold start. A message is `delivered` only until it has been
	 * handed on (or settled), and the alarm hands them on oldest first, so the position is the newest
	 * member's message that is no longer `delivered`: usually the first or second row read back.
	 */
	private recoverTurnPosition(agent: string): number {
		for (const row of this.chatDescending()) {
			if (row.author !== agent && row.status !== 'delivered') return row.n;
		}
		return 0;
	}

	/**
	 * The arrival watermark's next page (stage 7): every item past the position, oldest first, each
	 * with whether it starts a turn (an arrival stored `delivered`: owner mail, or a delivery to an
	 * `instruction` hook under its cap). Chat items come back too, never starting one (the turn
	 * watermark hands chat on), so the position moves past them and each item is read once, ever,
	 * however long since the last mail (scan-budget.md, fix 2). One range read of the primary key,
	 * which writes nothing, so a home full of stranger mail costs reads only. After a cold start the
	 * position is read back first.
	 */
	arrivalsPending(
		now: Date,
		limit = 50
	): { readonly n: number; readonly id: string; readonly starts: boolean }[] {
		if (!this.profileRow()) return [];
		this.arrivalPosition ??= this.recoverArrivalPosition(now).position;
		return this.sql
			.exec<Pick<ItemRow, 'n' | 'id' | 'channel' | 'status'>>(
				`SELECT n, id, channel, status FROM item WHERE n > ? ORDER BY n LIMIT ?`,
				this.arrivalPosition,
				limit
			)
			.toArray()
			.map((row) => ({
				n: row.n,
				id: row.id,
				starts: row.channel !== 'chat' && row.status === 'delivered'
			}));
	}

	/** Moves the arrival watermark past `n`, once the item there was handed on or skipped. */
	passedArrival(n: number): void {
		if (n > (this.arrivalPosition ?? 0)) this.arrivalPosition = n;
	}

	/** What a turn-starting arrival wrote, once: the alarm hands it on in the turn message. */
	takeArriveRows(itemId: string): number {
		const rows = this.arriveRows.get(itemId) ?? 0;
		this.arriveRows.delete(itemId);
		return rows;
	}

	/**
	 * Whether an arrival is still waiting to be handed on, so a woken home arms its alarm. The same
	 * bounded read as recovery, which it also does: the alarm then starts from where this stopped.
	 */
	arrivalWaiting(now: Date): boolean {
		if (!this.profileRow()) return false;
		const recovered = this.recoverArrivalPosition(now);
		this.arrivalPosition ??= recovered.position;
		return recovered.waiting;
	}

	/**
	 * Where the arrival watermark stands after a cold start. An arrival is `delivered` only until it
	 * has been handed on, and the alarm hands them on oldest first, so the position is the newest
	 * arrival that was handed on (`thinking`, `answered`, `failed`; `refused` is passed over, because
	 * a delivery over its hook's cap is stored refused without being handed on). Recovery reads back
	 * at most a day of items (`turnRules.arrivalRecoveryMs`): a turn root older than that, still
	 * `delivered`, is not started, and shows in the inbox as not answered. Reads only.
	 */
	private recoverArrivalPosition(now: Date): { position: number; waiting: boolean } {
		const floor = now.getTime() - turnRules.arrivalRecoveryMs;
		const page = 50;
		let before = Number.MAX_SAFE_INTEGER;
		let waiting = false;
		for (;;) {
			const rows = this.sql
				.exec<Pick<ItemRow, 'n' | 'channel' | 'status' | 'received_at'>>(
					`SELECT n, channel, status, received_at FROM item WHERE n < ? ORDER BY n DESC LIMIT ?`,
					before,
					page
				)
				.toArray();
			for (const row of rows) {
				if (row.received_at < floor) return { position: row.n, waiting };
				if (row.channel === 'chat' || row.status === null) continue;
				if (row.status === 'delivered') waiting = true;
				else if (row.status !== 'refused') return { position: row.n, waiting };
			}
			if (rows.length < page) return { position: 0, waiting };
			before = rows[rows.length - 1].n;
		}
	}

	/** Chat items newest first, a page at a time, read from `item_locale_idx`. */
	private *chatDescending(): Generator<Pick<ItemRow, 'n' | 'author' | 'status'>> {
		const page = 50;
		let before = Number.MAX_SAFE_INTEGER;
		for (;;) {
			const rows = this.sql
				.exec<Pick<ItemRow, 'n' | 'author' | 'status'>>(
					`SELECT n, author, status FROM item
					 WHERE locale = ? AND n < ? AND channel = 'chat' ORDER BY n DESC LIMIT ?`,
					chatLocale,
					before,
					page
				)
				.toArray();
			yield* rows;
			if (rows.length < page) return;
			before = rows[rows.length - 1].n;
		}
	}

	/**
	 * Settles a turn root with what became of its turn, once. An answer stores the agent's reply
	 * (caused by the root) and its `post` receipt (caused by the root's receipt). A refusal or failure
	 * records the reason and a receipt with that result; for an arrival (stage 7), whose words are not
	 * in the chat, that receipt comes with a reply saying why, so the owner sees it in chat. A chat
	 * root's status change takes a new place in the feed before the reply, so a reader catching up sees
	 * the message answered and then the answer; an arrival's writes its status alone. Settling a
	 * settled root changes nothing. Null when there is no such root.
	 */
	async settle(
		messageId: string,
		outcome: TurnOutcome,
		at: Date,
		notes: TurnNotes | null = null
	): Promise<Settled | null> {
		const from = this.written;
		const profile = this.profileRow();
		if (!profile || !this.turnRoot(messageId)) return null;

		const agentId = profile.agent_id;
		const agent = addressOf(agentId);
		const contentHash = await sha256(
			outcome.kind === 'answered' ? outcome.body : `${outcome.kind}:${outcome.reason}`
		);
		const reasonHash = outcome.kind === 'answered' ? null : await sha256(outcome.reason);

		return this.storage.transactionSync(() => {
			// Read again inside the transaction: another settle may have run during the hash.
			const current = this.turnRoot(messageId);
			if (!current) return null;
			if (isSettled(current.status as MessageStatus)) {
				return { message: toMessage(current, agentId), reply: null, meter: this.meterSince(from) };
			}
			const causeReceipt = this.receiptOf(current.receipt_id);

			const status: MessageStatus = outcome.kind;
			const reason = outcome.kind === 'answered' ? null : outcome.reason;
			const settled = this.markSettled(current, status, reason);
			const message = toMessage({ ...current, status, reason, seq: settled.seq }, agentId);
			// The home decides whether the turn was tainted, from what it gave the turn to read, ORed
			// with the consumer's word for what its loop read (recall R2: a content piece, a thread, the
			// web) and with a read pointer this turn left: a wrong `false` never removes taint.
			const tainted = () =>
				notes?.tainted === true ||
				turnTaint(current, this.turnParts(current, profile)) ||
				this.answers.turnRead(current.id, current.received_at, at.getTime());
			const recall = notes?.recall ?? null;

			if (outcome.kind !== 'answered') {
				const refusal = chainReceipt(
					{
						actor: agent,
						verb: 'post',
						target:
							current.channel === 'chat'
								? messageTarget(agentId, messageId)
								: inboxTarget(agentId, messageId),
						targetVersion: 1,
						result: outcome.kind,
						contentHash
					},
					{ id: this.newId(), occurredAt: at, cause: causeReceipt }
				);
				this.insertReceipt(refusal);
				const reply =
					current.channel === 'chat'
						? null
						: this.insertReply(agentId, current, outcome.reason, reasonHash!, {
								cause: refusal,
								at,
								seq: settled.replySeq,
								tainted: tainted(),
								recall
							});
				return { message, reply, meter: this.meterSince(from) };
			}

			const reply = this.insertReply(agentId, current, outcome.body, contentHash, {
				cause: causeReceipt,
				at,
				seq: settled.replySeq,
				tainted: tainted(),
				recall
			});
			return { message, reply, meter: this.meterSince(from) };
		});
	}

	/** A receipt that must exist, by id: a stored item or action always has its receipt. */
	private receiptOf(id: string): Receipt {
		const row = this.receiptRow(id);
		if (!row) throw new Error('A stored record has lost its receipt.');
		return toReceipt(row);
	}

	/**
	 * Moves a turn root to a settled status. A chat message takes a new place in the feed (`seq`); an
	 * arrival has none, so only its status and reason change (1 row). Returns the root's place, and
	 * the place a reply written next takes. Must run inside the caller's transaction.
	 */
	private markSettled(
		current: ItemRow,
		status: MessageStatus,
		reason: string | null
	): { seq: number | null; replySeq: number } {
		const seq = this.nextSeq();
		if (current.channel !== 'chat') {
			this.sql.exec(
				'UPDATE item SET status = ?, reason = ? WHERE id = ?',
				status,
				reason,
				current.id
			);
			return { seq: current.seq, replySeq: seq };
		}
		this.sql.exec(
			'UPDATE item SET status = ?, reason = ?, seq = ? WHERE id = ?',
			status,
			reason,
			seq,
			current.id
		);
		this.stageMessage({ ...current, status, reason, seq });
		return { seq, replySeq: seq + 1 };
	}

	/**
	 * Where the instruction a reply answers came from, when it was not chat (stage 7): the mail's
	 * subject, or the hook's `givenTo`. Written into the reply's meta, in its own insert.
	 */
	private answeringOf(root: ItemRow, known?: HookRow | null): MessageAnswering | null {
		if (root.channel === 'email')
			return { channel: 'email', label: root.subject ?? '(no subject)' };
		if (root.channel === 'webhook') {
			// `known`: the root's hook row, when the caller already read it (null: there is none).
			const hook = known === undefined ? this.hookOf(root.author) : known;
			return { channel: 'webhook', label: hook?.given_to ?? root.author };
		}
		return null;
	}

	/**
	 * Writes the agent's reply to a turn root, with its `post` receipt caused by `cause`. The agent's
	 * own words are `self` (ADR 0005, amended): never an instruction to itself, never content to wrap.
	 * A reply from a tainted turn is marked, so a later turn that reads it is tainted too, and a reply
	 * to a mail or a webhook says where the instruction came from. Must run inside the caller's
	 * transaction.
	 */
	private insertReply(
		agentId: string,
		root: ItemRow,
		body: string,
		contentHash: string,
		stamp: {
			cause: Receipt;
			at: Date;
			seq: number;
			tainted: boolean;
			actionId?: string;
			/** The turn's recall summary (R2), into the reply's `meta.recall`: no extra row. */
			recall?: TurnRecall | null;
		}
	): Message {
		const replyId = this.newId();
		const receipt = chainReceipt(
			{
				actor: addressOf(agentId),
				verb: 'post',
				target: messageTarget(agentId, replyId),
				targetVersion: 1,
				result: 'ok',
				contentHash
			},
			{ id: this.newId(), occurredAt: stamp.at, cause: stamp.cause }
		);
		this.insertReceipt(receipt);
		const reply = this.insertItem({
			id: replyId,
			draft: chatDraft(
				addressOf(agentId),
				'self',
				body,
				contentHash,
				stamp.tainted,
				this.answeringOf(root),
				stamp.actionId ?? null,
				recallMetaOf(stamp.recall)
			),
			externalId: null,
			receivedAt: stamp.at.getTime(),
			causeId: root.id,
			seq: stamp.seq,
			status: 'delivered',
			receiptId: receipt.id
		});
		return toMessage(reply, agentId);
	}

	/** The issued hook a `hook:<hookId>` author names. Undefined for a legacy `hook:<source>`. */
	private hookOf(author: string): HookRow | undefined {
		return author.startsWith('hook:') ? this.hookRow(author.slice('hook:'.length)) : undefined;
	}

	/**
	 * Who asked for what a root started, read now: a hook's revocation is the home's own record. Fails
	 * closed: an author that can name no initiator reads as a revoked hook, which never acts.
	 */
	private initiatorFor(author: string, known?: HookRow | null): Initiator {
		const hook = known === undefined ? this.hookOf(author) : known;
		return (
			initiatorOf(author, !hook || hook.revoked_at !== null) ?? {
				kind: 'hook',
				key: 'hook:unknown',
				hookId: 'unknown',
				revoked: true
			}
		);
	}

	/**
	 * What a turn reads, oldest first (plan decision 9; stage 7 for arrivals):
	 *
	 * - Chat: the agent's constitution, the chat messages before this one (members' as `instruction`,
	 *   the agent's own as `self`), the newest inbox items that arrived since the previous chat
	 *   message, each with its stored trust, and the message.
	 * - Email: the constitution, the chat messages before it, and the mail as `instruction` (who it is
	 *   from, its subject, and the owner's own words), with anything quoted or forwarded after them as
	 *   a `content` part. Nothing else from the inbox.
	 * - Webhook: the constitution and the delivery, as `instruction`. Never the owner's chat, so no
	 *   prompt a hook starts holds the owner's conversation.
	 */
	private turnParts(
		message: ItemRow,
		profile: ProfileRow,
		offer: { readonly recall: boolean } = { recall: false }
	): TurnPart[] {
		const agent = addressOf(profile.agent_id);
		const constitution: TurnPart = {
			trust: 'instruction',
			role: 'system',
			text: turnInstructions({ name: profile.name, purpose: profile.purpose }, offer)
		};
		const partOf = (row: ItemRow): TurnPart => {
			if (row.author === agent || row.trust === 'self') {
				const meta = row.meta ? (JSON.parse(row.meta) as { tainted?: boolean }) : null;
				return { trust: 'self', text: partText(row), tainted: meta?.tainted === true };
			}
			if (row.trust === 'instruction')
				return { trust: 'instruction', role: 'user', text: partText(row) };
			return { trust: 'content', source: `${row.channel} from ${row.author}`, text: partText(row) };
		};

		if (message.channel === 'webhook') {
			const label = this.hookOf(message.author)?.given_to ?? message.author;
			return [
				constitution,
				{
					trust: 'instruction',
					role: 'user',
					text: cut(`Webhook "${label}"\n\n${partText(message)}`)
				}
			];
		}

		// Every chat item is in the chat locale (`chatDraft`), so the history is one range of
		// `item_locale_idx`, however much mail arrived in between (scan-budget.md, fix 1).
		const history = this.sql
			.exec<ItemRow>(
				`SELECT ${itemColumns} FROM item
				 WHERE locale = ? AND channel = 'chat' AND n < ? ORDER BY n DESC LIMIT ?`,
				chatLocale,
				message.n,
				turnRules.history - 1
			)
			.toArray();

		if (message.channel !== 'chat') {
			const sender = message.author.startsWith('person:')
				? message.author.slice('person:'.length)
				: message.author;
			const { own, quoted } = splitQuoted(message.body);
			const mail = partText({ subject: message.subject, body: own });
			return [
				constitution,
				...history.reverse().map(partOf),
				{ trust: 'instruction', role: 'user', text: cut(`From: ${sender}\n${mail}`) },
				...(quoted
					? [
							{
								trust: 'content' as const,
								source: `quoted in an email from ${sender}`,
								text: cut(quoted)
							}
						]
					: [])
			];
		}

		const previous = history[0]?.n ?? 0;
		const arrived = this.sql
			.exec<ItemRow>(
				`SELECT ${itemColumns} FROM item WHERE n > ? AND n < ? AND channel <> 'chat'
				 ORDER BY n DESC LIMIT ?`,
				previous,
				message.n,
				turnRules.inboxItems
			)
			.toArray();
		const read = [...history, ...arrived, message].sort((a, b) => a.n - b.n);
		return [constitution, ...read.map(partOf)];
	}

	private actionRow(id: string): ActionRow | undefined {
		return this.sql.exec<ActionRow>(`SELECT * FROM action WHERE id = ?`, id).toArray()[0];
	}

	private actionFor(messageId: string): ActionRow | undefined {
		return this.sql
			.exec<ActionRow>(`SELECT * FROM action WHERE message_id = ?`, messageId)
			.toArray()[0];
	}

	private approvalRow(id: string): ApprovalRow | undefined {
		return this.sql.exec<ApprovalRow>(`SELECT * FROM approval WHERE id = ?`, id).toArray()[0];
	}

	private approvalFor(actionId: string): ApprovalRow | undefined {
		return this.sql
			.exec<ApprovalRow>(`SELECT * FROM approval WHERE action_id = ?`, actionId)
			.toArray()[0];
	}

	/** Whether this agent has completed an action on the place: rule 5b's known destination. */
	private knownDestination(destination: string): boolean {
		return (
			this.sql
				.exec(
					`SELECT 1 AS known FROM action WHERE destination = ? AND status = 'completed' LIMIT 1`,
					destination
				)
				.toArray().length > 0
		);
	}

	/** Who the agent is, as a turn needs it. Null for a home with no owner recorded yet. */
	private turnAgent(profile: ProfileRow): TurnContext['agent'] | null {
		if (!profile.organization_id) return null;
		return {
			id: profile.agent_id,
			name: profile.name,
			purpose: profile.purpose,
			organizationId: profile.organization_id,
			jurisdiction: profile.jurisdiction
		};
	}

	/**
	 * What the consumer needs to answer a message: who the agent is, what the turn reads, whether it
	 * is tainted, and the action already proposed for it, if any (resume it; don't think again).
	 * Reads only. Null when there is nothing to answer: the message is unknown, settled, or the
	 * agent's own, or the home has no owner yet.
	 */
	turnContext(messageId: string, attempt?: number): StoredTurnContext | null {
		const profile = this.profileRow();
		const row = this.turnRoot(messageId);
		if (!profile || !row || isSettled(row.status as MessageStatus)) return null;
		if (row.author === addressOf(profile.agent_id)) return null;
		const agent = this.turnAgent(profile);
		if (!agent) return null;
		if (attempt !== undefined) {
			const running = this.turnClaims.get(messageId);
			if (running !== undefined && attempt <= running) return null; // a duplicate delivery
			this.turnClaims.delete(messageId);
			this.turnClaims.set(messageId, attempt);
			if (this.turnClaims.size > 256) this.turnClaims.delete(this.turnClaims.keys().next().value!);
		}
		// Recall R2: the owner's settings decide whether this turn is offered the recall tools.
		const settings = this.recall.settings();
		const offered = recallOffered(settings, { ...row, trust: row.trust as Trust });
		const parts = this.turnParts(row, profile, { recall: offered });
		const action = this.actionFor(messageId);
		// Reads only, but the first context for a message reports what the alarm wrote handing it on.
		const handedOn = this.alarmRows.get(messageId) ?? 0;
		this.alarmRows.delete(messageId);
		// The root's hook, read once: who asked, and what the reply will say it answers (stage 8).
		const hook = this.hookOf(row.author) ?? null;
		return {
			agent,
			message: {
				id: row.id,
				author: row.author,
				receiptId: row.receipt_id,
				trust: row.trust as Trust,
				channel: row.channel as TurnChannel,
				receivedAt: new Date(row.received_at)
			},
			initiator: this.initiatorFor(row.author, hook),
			parts,
			tainted: turnTaint(row, parts),
			action: action ? toAction(action) : null,
			meter: this.meterSince(this.written - handedOn),
			answering: this.answeringOf(row, hook),
			recall: { on: settings.on, offered }
		};
	}

	/** A granted action, for the consumer to run: the action, its approval, and the agent. */
	actionContext(actionId: string): ActionContext | null {
		const profile = this.profileRow();
		const row = this.actionRow(actionId);
		if (!profile || !row) return null;
		const agent = this.turnAgent(profile);
		if (!agent) return null;
		const approval = this.approvalFor(actionId);
		const root = this.itemRow(row.message_id);
		return {
			action: toAction(row),
			approval: approval ? toApproval(approval) : null,
			agent,
			initiator: this.initiatorFor(row.initiator),
			channel: (root?.channel ?? 'chat') as TurnChannel
		};
	}

	/** The gate an action already recorded passed, read back from its status and approval. */
	private gateOf(action: ActionRow, approval: ApprovalRow | undefined): Gate {
		if (approval) return { decision: 'approval', reason: approval.reason as ApprovalReason };
		if (action.status === 'refused' && action.receipt_id) {
			const reason = action.reason;
			if (
				reason === 'content_root' ||
				reason === 'too_many' ||
				reason === 'unknown_tool' ||
				reason === 'no_place' ||
				reason === 'outside_scope'
			) {
				return { decision: 'refused', reason };
			}
		}
		return { decision: 'run' };
	}

	/**
	 * Records the action a turn proposed, before anything is dispatched (ADR 0005 rule 5b). In one
	 * transaction: the root must be an instruction, the turn may propose one action, and the tool must
	 * be one the agent has. Then a public forum, or a tainted turn's new destination, waits on an
	 * approval, and anything else is `ready` for the consumer to run.
	 *
	 * - `ready`: nothing else is written; the consumer dispatches it and calls `complete`.
	 * - `awaiting_approval`: an approval is written, and the message settles with a reply saying an
	 *   admin must approve it.
	 * - `refused`: a completion receipt with result `refused`, and the message settles refused.
	 *
	 * `tainted` is the consumer's word, ORed with the home's own reading of what the turn read, so a
	 * wrong `false` can never remove taint. Unique per message: a second call answers with the action
	 * already recorded. Null when the message is unknown or the agent's own, or settled with no action.
	 */
	async propose(
		messageId: string,
		proposals: readonly ResolvedProposal[],
		tainted: boolean,
		at: Date,
		extras: {
			readonly cites: readonly CitedRead[];
			readonly recall: TurnRecall | null;
		} | null = null
	): Promise<Proposed | null> {
		const from = this.written;
		const profile = this.profileRow();
		const row = this.turnRoot(messageId);
		if (!profile || !row || row.author === addressOf(profile.agent_id)) return null;
		const agentId = profile.agent_id;

		const recorded = () => {
			const existing = this.actionFor(messageId);
			if (!existing) return null;
			const approval = this.approvalFor(existing.id);
			return {
				action: toAction(existing),
				gate: this.gateOf(existing, approval),
				approval: approval ? toApproval(approval) : null,
				reply: null,
				meter: this.meterSince(from)
			};
		};
		const already = recorded();
		if (already) return already;
		if (isSettled(row.status as MessageStatus)) return null;

		const first = proposals[0];
		if (!first) throw new Error('A proposal needs at least one action.');
		const { input, destination, visibility } = this.inputOf(first);
		const inputHash = await sha256(canonicalInput(input));
		const summary = actionSummary({ input, destination });

		// Every reply this call might write, hashed before the transaction (hashing is async).
		const waiting = (reason: ApprovalReason) =>
			`${profile.name} needs an admin to approve this first: ${summary} (${approvalReasonText(reason)}).`;
		const waitingHashes = {
			public: await sha256(waiting('public')),
			new_destination: await sha256(waiting('new_destination'))
		};
		// An arrival's refusal is told in a reply, since its words are not in the chat (stage 7).
		const refusals: readonly RefusalReason[] = [
			'content_root',
			'too_many',
			'unknown_tool',
			'no_place',
			'outside_scope'
		];
		const refusalHashes = new Map<RefusalReason, string>();
		if (row.channel !== 'chat') {
			for (const reason of refusals) {
				refusalHashes.set(reason, await sha256(actionReasonText(reason, profile.name)));
			}
		}

		return this.storage.transactionSync(() => {
			const raced = recorded();
			if (raced) return raced;
			const current = this.turnRoot(messageId);
			if (!current || isSettled(current.status as MessageStatus)) return null;

			// Recall R2: a read pointer this turn left taints it too (the posts were other people's).
			const taint =
				tainted ||
				turnTaint(current, this.turnParts(current, profile)) ||
				this.answers.turnRead(current.id, current.received_at, at.getTime());
			const recall = extras?.recall ?? null;
			const gate = gateFor({
				root: current.trust as Trust,
				count: proposals.length,
				tool: first.tool,
				visibility,
				tainted: taint,
				placeFound: first.tool !== 'post' || destination !== null,
				knownDestination: destination !== null && this.knownDestination(destination),
				scope: this.scopeOf(current),
				place: first.tool === 'post' ? destination : null
			});
			const status: ActionStatus =
				gate.decision === 'run'
					? 'ready'
					: gate.decision === 'approval'
						? 'awaiting_approval'
						: 'refused';
			const id = this.newId();
			const time = at.getTime();
			const cause = this.receiptOf(current.receipt_id);
			this.sql.exec(
				`INSERT INTO action (id, message_id, cause_receipt_id, initiator, tool, destination,
				 visibility, input, input_hash, tainted, status, reason, result, receipt_id, created_at,
				 updated_at, cites) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
				id,
				messageId,
				cause.id,
				current.author,
				input.tool,
				destination,
				visibility,
				canonicalInput(input),
				inputHash,
				taint ? 1 : 0,
				status,
				gate.decision === 'refused' ? gate.reason : null,
				time,
				time,
				citesValue(extras?.cites)
			);

			let approval: Approval | null = null;
			let waits: ApprovalRow | null = null;
			let reply: Message | null = null;
			if (gate.decision === 'approval') {
				const approvalId = this.newId();
				this.sql.exec(
					`INSERT INTO approval (id, action_id, reason, status, requested_at)
					 VALUES (?, ?, ?, 'pending', ?)`,
					approvalId,
					id,
					gate.reason,
					time
				);
				waits = this.approvalRow(approvalId)!;
				approval = toApproval(waits);
				const settled = this.markSettled(current, 'answered', null);
				reply = this.insertReply(
					agentId,
					current,
					waiting(gate.reason),
					waitingHashes[gate.reason],
					{
						cause,
						at,
						seq: settled.replySeq,
						tainted: taint,
						recall
					}
				);
			} else if (gate.decision === 'refused') {
				const action = toAction(this.actionRow(id)!);
				const receipt = chainReceipt(
					{
						actor: addressOf(agentId),
						...receiptOf(action, null, agentId),
						targetVersion: 1,
						result: 'refused',
						contentHash: inputHash,
						actionId: id
					},
					{ id: this.newId(), occurredAt: at, cause }
				);
				this.insertReceipt(receipt);
				this.sql.exec(`UPDATE action SET receipt_id = ? WHERE id = ?`, receipt.id, id);
				const because = actionReasonText(gate.reason, profile.name);
				const settled = this.markSettled(current, 'refused', because);
				const hash = refusalHashes.get(gate.reason);
				if (current.channel !== 'chat' && hash) {
					reply = this.insertReply(agentId, current, because, hash, {
						cause: receipt,
						at,
						seq: settled.replySeq,
						tainted: taint,
						recall
					});
				}
			}
			const recordedAction = this.actionRow(id)!;
			if (waits) this.stageApproval(waits, recordedAction);
			return {
				action: toAction(recordedAction),
				gate,
				approval,
				reply,
				meter: this.meterSince(from)
			};
		});
	}

	/**
	 * The scope a root's action is bounded by: its hook's, for a delivery to an issued hook (stage 7);
	 * null for chat and mail. Fails closed: a webhook root whose hook is gone has an empty scope.
	 */
	private scopeOf(root: ItemRow): HookScope | null {
		if (root.channel !== 'webhook') return null;
		const hook = this.hookOf(root.author);
		return (hook ? toHook(hook).scope : null) ?? { tools: [], places: [] };
	}

	/** The canonical input and destination of a proposal. A forum's place id is allocated here. */
	private inputOf(proposal: ResolvedProposal): {
		input: ActionInput;
		destination: PlaceKey | null;
		visibility: ForumVisibility | null;
	} {
		if (proposal.tool === 'create_forum') {
			const visibility = proposal.visibility ?? 'organisation';
			return {
				input: { tool: 'create_forum', title: proposal.title, visibility },
				destination: placeKeyOf(this.newPlaceId()),
				visibility
			};
		}
		if (proposal.tool === 'post') {
			const placeId = proposal.place ? placeIdOf(proposal.place) : null;
			return {
				input: {
					tool: 'post',
					placeId,
					threadId: proposal.thread ?? null,
					title: proposal.title ?? null,
					body: proposal.body
				},
				destination: placeId ? placeKeyOf(placeId) : null,
				visibility: null
			};
		}
		return { input: { tool: 'unknown' }, destination: null, visibility: null };
	}

	/**
	 * Records what became of a dispatched action, once: its result, a completion receipt carrying the
	 * action id (caused by the instruction's receipt, or by the grant), and the agent's reply, in one
	 * transaction. A forum the place reused becomes the action's destination, so the agent knows it.
	 * The message settles if it has not: answered on success, else refused or failed with the reason.
	 * Idempotent: an action that already ended answers with what it recorded. Null when there is no
	 * such action, or it still waits for an admin.
	 */
	async complete(
		actionId: string,
		outcome: ActionOutcome,
		say: string,
		at: Date,
		recall: TurnRecall | null = null
	): Promise<Completed | null> {
		const from = this.written;
		const profile = this.profileRow();
		const row = this.actionRow(actionId);
		if (!profile || !row) return null;
		const agentId = profile.agent_id;

		const ended = (action: ActionRow) => {
			if (!action.receipt_id) return null;
			const receipt = this.receiptOf(action.receipt_id);
			// The reply is caused by the action's message (`insertReply`), and its receipt by the
			// action's ending receipt: found by the message's few replies (`item_cause_idx`), not
			// by every item (scan-budget.md, fix 8).
			const replyRow = this.sql
				.exec<ItemRow>(
					`SELECT i.* FROM item i JOIN receipt r ON r.id = i.receipt_id
					 WHERE i.cause_id = ? AND r.cause_id = ? AND i.channel = 'chat' LIMIT 1`,
					action.message_id,
					receipt.id
				)
				.toArray()[0];
			return {
				action: toAction(action),
				receipt,
				reply: replyRow ? toMessage(replyRow, agentId) : null,
				meter: this.meterSince(from)
			};
		};
		if (settledActions.includes(row.status as ActionStatus)) return ended(row);
		if (row.status !== 'ready') return null;

		const text =
			say.trim() || (outcome.ok ? 'Done.' : actionReasonText(outcome.reason, profile.name));
		const replyHash = await sha256(text);

		return this.storage.transactionSync(() => {
			const current = this.actionRow(actionId);
			if (!current) return null;
			if (settledActions.includes(current.status as ActionStatus)) return ended(current);
			if (current.status !== 'ready') return null;
			const message = this.turnRoot(current.message_id);
			if (!message) throw new Error('An action has lost its message.');

			const approval = this.approvalFor(actionId);
			const cause = this.receiptOf(
				approval?.status === 'granted' && approval.receipt_id
					? approval.receipt_id
					: current.cause_receipt_id
			);
			const action = toAction(current);
			const result = outcome.ok ? outcome.result : null;
			const status: ActionStatus = outcome.ok ? 'completed' : outcome.failed ? 'failed' : 'refused';
			const receipt = chainReceipt(
				{
					actor: addressOf(agentId),
					...receiptOf(action, result, agentId),
					targetVersion: 1,
					result: outcome.ok ? 'ok' : outcome.failed ? 'failed' : 'refused',
					contentHash: current.input_hash,
					actionId
				},
				{ id: this.newId(), occurredAt: at, cause }
			);
			this.insertReceipt(receipt);
			this.sql.exec(
				`UPDATE action SET status = ?, reason = ?, result = ?, receipt_id = ?, destination = ?,
				 updated_at = ? WHERE id = ?`,
				status,
				outcome.ok ? null : outcome.reason,
				result ? JSON.stringify(result) : null,
				receipt.id,
				result ? placeKeyOf(result.placeId) : current.destination,
				at.getTime(),
				actionId
			);

			let seq = this.nextSeq();
			if (!isSettled(message.status as MessageStatus)) {
				seq = (
					outcome.ok
						? this.markSettled(message, 'answered', null)
						: this.markSettled(
								message,
								outcome.failed ? 'failed' : 'refused',
								actionReasonText(outcome.reason, profile.name)
							)
				).replySeq;
			}
			const reply = this.insertReply(agentId, message, text, replyHash, {
				cause: receipt,
				at,
				seq,
				tainted: current.tainted === 1,
				actionId,
				recall
			});
			const completed = this.actionRow(actionId)!;
			// An action an admin granted: its card now shows where it went, and that it ran.
			if (approval) this.stageApproval(approval, completed);
			return {
				action: toAction(completed),
				receipt,
				reply,
				meter: this.meterSince(from)
			};
		});
	}

	/**
	 * An admin's decision on a pending approval, once. A grant writes a `grant` receipt (caused by the
	 * instruction), makes the action `ready`, and queues it for the consumer. A revoke writes a
	 * `revoke` receipt and refuses the action. Neither calls a model. The same decision again answers
	 * with the first; the other decision is `conflict`. Null when there is no such approval.
	 */
	resolveApproval(
		approvalId: string,
		change: { decision: ApprovalDecision; actor: `user:${string}`; at: Date }
	): Resolved | 'conflict' | null {
		const profile = this.profileRow();
		if (!profile) return null;
		const agentId = profile.agent_id;

		return this.storage.transactionSync(() => {
			const start = this.written;
			const row = this.approvalRow(approvalId);
			if (!row) return null;
			const action = this.actionRow(row.action_id);
			if (!action) throw new Error('An approval has lost its action.');
			const status = statusAfter(change.decision);
			if (row.status !== 'pending') {
				return row.status === status
					? { approval: toApproval(row), action: toAction(action), fresh: false }
					: 'conflict';
			}

			const time = change.at.getTime();
			const receipt = chainReceipt(
				{
					actor: change.actor,
					verb: change.decision,
					target: approvalTarget(agentId, approvalId),
					targetVersion: 1,
					result: 'ok',
					contentHash: action.input_hash,
					actionId: action.id
				},
				{ id: this.newId(), occurredAt: change.at, cause: this.receiptOf(action.cause_receipt_id) }
			);
			this.insertReceipt(receipt);
			this.sql.exec(
				`UPDATE approval SET status = ?, resolved_by = ?, resolved_at = ?, receipt_id = ?
				 WHERE id = ?`,
				status,
				change.actor,
				time,
				receipt.id,
				approvalId
			);
			if (change.decision === 'grant') {
				this.sql.exec(
					`UPDATE action SET status = 'ready', updated_at = ? WHERE id = ?`,
					time,
					action.id
				);
				this.sql.exec(
					`INSERT INTO outbox (id, kind, payload, created_at) VALUES (?, 'action', ?, ?)`,
					this.newId(),
					JSON.stringify({ actionId: action.id, rows: this.written - start + 1 }),
					time
				);
			} else {
				this.sql.exec(
					`UPDATE action SET status = 'refused', reason = 'approval_revoked', receipt_id = ?,
					 updated_at = ? WHERE id = ?`,
					receipt.id,
					time,
					action.id
				);
			}
			const resolved = this.approvalRow(approvalId)!;
			const resolvedAction = this.actionRow(action.id)!;
			this.stageApproval(resolved, resolvedAction);
			return {
				approval: toApproval(resolved),
				action: toAction(resolvedAction),
				fresh: true
			};
		});
	}

	/**
	 * Approvals newest first, one page at a time, optionally of one status. A pending page reads the
	 * partial pending index; the others are few (one per approval ever asked for).
	 */
	approvals(
		status: ApprovalStatus | null,
		cursor: string | null,
		limit: number
	): Page<ApprovalView> {
		const after = decodeCursor(cursor);
		const where: string[] = [];
		const bindings: SqlValue[] = [];
		if (status) {
			where.push('p.status = ?');
			bindings.push(status);
		}
		if (after) {
			where.push('(p.requested_at < ? OR (p.requested_at = ? AND p.id < ?))');
			bindings.push(after.at.getTime(), after.at.getTime(), after.id);
		}
		const rows = this.sql
			.exec<
				ApprovalRow & {
					a_tool: string;
					a_destination: string | null;
					a_initiator: string;
					a_input: string;
					a_tainted: number;
					a_cites: string | null;
				}
			>(
				`SELECT p.*, a.tool AS a_tool, a.destination AS a_destination,
				 a.initiator AS a_initiator, a.input AS a_input, a.tainted AS a_tainted,
				 a.cites AS a_cites
				 FROM approval p JOIN action a ON a.id = p.action_id
				 ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
				 ORDER BY p.requested_at DESC, p.id DESC LIMIT ?`,
				...bindings,
				limit + 1
			)
			.toArray();
		const views = rows.map((row) =>
			toApprovalView(row, {
				id: row.action_id,
				tool: row.a_tool,
				destination: row.a_destination,
				initiator: row.a_initiator,
				input: row.a_input,
				tainted: row.a_tainted,
				cites: row.a_cites
			})
		);
		return pageFrom(views, limit, (view) => ({ at: view.requestedAt, id: view.id }));
	}

	/**
	 * The agent's birth receipt: the first `create` of its address. It is the home's first receipt,
	 * so the trail index read oldest first finds it in a row or two. Without `INDEXED BY`, SQLite
	 * (with no statistics) scans and sorts every receipt instead (scan-budget.md, fix 9).
	 */
	private birthReceipt(agentId: string): ReceiptRow | undefined {
		return this.sql
			.exec<ReceiptRow>(
				`SELECT ${receiptColumns} FROM receipt INDEXED BY receipt_occurred_at_id_idx
				 WHERE verb = 'create' AND target = ? ORDER BY occurred_at, id LIMIT 1`,
				addressOf(agentId)
			)
			.toArray()[0];
	}

	/**
	 * What the birth recorded: the profile, the birth receipt, and the owner's address. For a birth
	 * that threw after the home committed, so the caller can tell success from failure. Null when the
	 * home was never born.
	 */
	birthRecord(): { profile: AgentProfile; receipt: Receipt; ownerAddress: IssuedAddress } | null {
		const profile = this.profileRow();
		if (!profile) return null;
		const receipt = this.birthReceipt(profile.agent_id);
		if (!receipt) return null;
		const address = this.sql
			.exec<AddressRow>(
				`SELECT m.* FROM mail_address m JOIN receipt r ON r.id = m.receipt_id
				 WHERE r.cause_id = ? ORDER BY m.issued_at, m.id LIMIT 1`,
				receipt.id
			)
			.toArray()[0];
		if (!address) return null;
		return {
			profile: toProfile(profile),
			receipt: toReceipt(receipt),
			ownerAddress: toAddress(address)
		};
	}

	/**
	 * The arrival this author already delivered under this id, if any: what `arrive` would return as
	 * a duplicate. Lets mail stop before reading its body or storing its bytes (stage 5).
	 */
	async arrivedAs(externalId: string, author: string): Promise<Arrived | null> {
		const id = await itemIdOf(author, externalId);
		const profile = this.profileRow();
		if (!profile) return null;
		const existing = this.byRedeliveryKey(id, externalId, author);
		if (!existing) return null;
		return this.duplicateOf(existing, profile.agent_id);
	}

	/** A stored item and its receipt, as a redelivery's answer. */
	private duplicateOf(existing: ItemRow, agentId: string): Arrived {
		const receipt = this.receiptRow(existing.receipt_id);
		if (!receipt) throw new Error('A stored item has lost its receipt.');
		return { item: toItem(existing, agentId), receipt: toReceipt(receipt), duplicate: true };
	}

	/**
	 * Records that a stored message also came through this address (stage 7): its `via` edge, once
	 * (`INSERT OR IGNORE`: 2 rows when new, 0 when known), and the address's entity on first sight.
	 * Nothing else: trust is never rewritten, and no turn starts. True when the edge is new. Must run
	 * inside the caller's transaction.
	 */
	private recordPath(item: ItemRow, target: string, at: Date): boolean {
		const before = this.written;
		this.sql.exec(
			`INSERT OR IGNORE INTO edge (from_key, kind, to_key, item_id, created_at)
			 VALUES (?, 'via', ?, ?, ?)`,
			itemKey(item.id),
			target,
			item.id,
			at.getTime()
		);
		if (this.written === before) return false;
		this.sql.exec(
			`INSERT INTO entity (key, label, first_seen, last_seen, items) VALUES (?, NULL, ?, ?, 1)
			 ON CONFLICT (key) DO NOTHING`,
			target,
			at.getTime(),
			at.getTime()
		);
		return true;
	}

	/**
	 * For mail arriving at an issued address (stage 7, replacing `admission`): whether the address
	 * takes it (`admits`), the address and the home's owner, and the arrival this message already
	 * made. A known message arriving through another address gains that address's `via` edge and
	 * nothing else. Null when there is no such address or the home was never born; `unowned` for a
	 * home born before stage 4, which the caller adopts and asks again.
	 */
	async admit(addressId: string, seen: MailSeen): Promise<Admission | 'unowned' | null> {
		const owner = this.owner();
		if (owner === null) return null;
		if (owner === 'unowned') return 'unowned';
		const row = this.addressRow(addressId);
		if (!row) return null;
		const address = toAddress(row);
		const admitted = admits(address, seen.sender, seen.at, seen.authenticated);
		if (!admitted.ok) return admitted;

		const id = await itemIdOf(seen.author, seen.externalId);
		const agentId = this.profileRow()!.agent_id;
		return this.storage.transactionSync(() => {
			const existing = this.byRedeliveryKey(id, seen.externalId, seen.author);
			const newPath = existing
				? this.recordPath(existing, addressTarget(agentId, addressId), seen.at)
				: false;
			return {
				ok: true as const,
				address,
				organizationId: owner.organizationId,
				earlier: existing ? this.duplicateOf(existing, agentId) : null,
				newPath
			};
		});
	}

	/**
	 * Stores an item from any channel but chat and hooks: the receipt, the item, its edges, and its
	 * entities, in one transaction. The sender's id (or, without one, the content hash) is the
	 * redelivery key: a second delivery returns the first with `duplicate: true`. No model is called.
	 *
	 * Mail comes `via` an issued address (stage 7). Its admission is decided again inside the
	 * transaction, so an address revoked since `admit` stores nothing (`{ refused }`). The address's
	 * `via` edge is written with the item, or added to the item a second path already stored (never
	 * changing its trust). Owner mail (`instruction`, by `via`) is stored `delivered`, which is what
	 * starts its turn: the alarm's arrival pass hands it on.
	 */
	async arrive(arrival: HomeArrival & { via?: undefined }): Promise<Arrived | null>;
	async arrive(arrival: HomeArrival): Promise<ArriveResult | null>;
	async arrive(arrival: HomeArrival): Promise<ArriveResult | null> {
		const { draft, via } = arrival;
		if (draft.channel === 'chat')
			throw new Error('Chat arrives through post, which starts a turn.');
		const externalId = draft.externalId ?? draft.contentHash;
		// Hashed before the transaction (hashing is async): the item's id is its redelivery key.
		const id = await itemIdOf(draft.author, externalId);
		const profile = this.profileRow();
		if (!profile) return null;
		const agentId = profile.agent_id;
		const path = via ? addressTarget(agentId, via.addressId) : null;

		return this.storage.transactionSync((): ArriveResult => {
			const start = this.written;
			if (via) {
				const address = this.addressRow(via.addressId);
				if (!address) return { refused: 'revoked' };
				const admitted = admits(toAddress(address), via.sender, arrival.at, via.authenticated);
				if (!admitted.ok) return { refused: admitted.reason };
			}
			const existing = this.byRedeliveryKey(id, externalId, draft.author);
			if (existing) {
				if (path) this.recordPath(existing, path, arrival.at);
				return this.duplicateOf(existing, agentId);
			}

			const receipt = chainReceipt(
				{
					actor: draft.author,
					verb: 'post',
					target: inboxTarget(agentId, id),
					targetVersion: 1,
					result: 'ok',
					contentHash: draft.contentHash
				},
				{ id: this.newId(), occurredAt: arrival.at, cause: null }
			);
			this.insertReceipt(receipt);
			const starts = path !== null && draft.channel === 'email' && draft.trust === 'instruction';
			const row = this.insertItem({
				id,
				draft: path ? { ...draft, edges: [{ kind: 'via', to: path }, ...draft.edges] } : draft,
				externalId,
				receivedAt: arrival.at.getTime(),
				causeId: null,
				seq: null,
				status: starts ? 'delivered' : null,
				receiptId: receipt.id
			});
			// The rows this arrival wrote, counted, for its turn's meter. The alarm hands them on.
			if (starts) this.arriveRows.set(id, this.written - start);
			return { item: toItem(row, agentId), receipt, duplicate: false };
		});
	}

	/**
	 * A delivery to one of the agent's hooks, in one call (stage 7): find the hook, check the scheme,
	 * the window (against `now`, the home's clock), and the signature, then store the item in one
	 * transaction that reads the hook's revocation again. Trust is the hook's. A delivery to an
	 * `instruction` hook is stored `delivered`, which starts its turn, or `refused` over its daily cap,
	 * which starts nothing. The same `webhook-id` with the same bytes is the same item; with other
	 * bytes it is `conflict`, and nothing is stored. The legacy hook keeps its old rules: the old
	 * scheme, `hook:<source>` as author, and the payload's id (or its bytes) as redelivery key.
	 */
	async receiveHook(input: HookDeliveryInput, now: Date): Promise<HookReceived> {
		const notFound = { ok: false, reason: 'hook_not_found' } as const;
		const profile = this.profileRow();
		if (!profile) return notFound;
		const agentId = profile.agent_id;
		// The legacy URL reaches the legacy hook only, and an issued hook's URL never reaches it.
		if (input.hookId === legacyHookId) return notFound;
		const hookId = input.hookId ?? legacyHookId;
		const hook = this.hookRow(hookId);
		if (!hook) return notFound;
		if (hook.revoked_at !== null) return { ok: false, reason: 'hook_revoked' };
		const { delivery } = input;
		if (delivery.scheme !== hook.scheme) return { ok: false, reason: 'invalid_signature' };
		if (
			delivery.scheme === 'v1' &&
			(delivery.id.length === 0 || delivery.id.length > hookRules.webhookIdMax)
		) {
			return { ok: false, reason: 'invalid_arrival' };
		}

		const verdict = await verifyDelivery(hook.secret, delivery, now);
		if (verdict !== 'ok') return { ok: false, reason: verdict };
		let read: ReturnType<typeof readHookDelivery>;
		try {
			read = readHookDelivery(delivery.body);
		} catch (error) {
			if (error instanceof InvalidArrivalError) return { ok: false, reason: 'invalid_arrival' };
			throw error;
		}

		const issued = toHook(hook);
		const author = delivery.scheme === 'v1' ? hookAuthor(issued) : read.author;
		const contentHash = await sha256(delivery.body);
		const externalId = delivery.scheme === 'v1' ? delivery.id : (read.externalId ?? contentHash);
		const id = await itemIdOf(author, externalId);
		const draft: ItemDraft = {
			channel: 'webhook',
			locale: author,
			author,
			authorLabel: delivery.scheme === 'v1' ? issued.givenTo : null,
			trust: issued.trust,
			subject: read.subject,
			body: read.body,
			contentHash,
			externalId,
			attachments: [],
			meta: read.meta,
			edges: mentionsIn(`${read.subject ?? ''}\n${read.body}`).map((to) => ({
				kind: 'mentions',
				to
			}))
		};
		const answer = { id: issued.id, trust: issued.trust, givenTo: issued.givenTo };

		return this.storage.transactionSync((): HookReceived => {
			const start = this.written;
			// Read again inside the transaction: a revoke may have run during the HMAC.
			if (this.hookRow(hookId)?.revoked_at !== null) return { ok: false, reason: 'hook_revoked' };
			const existing = this.byRedeliveryKey(id, externalId, author);
			if (existing) {
				if (delivery.scheme === 'v1' && existing.content_hash !== contentHash) {
					return { ok: false, reason: 'conflict' };
				}
				return {
					ok: true,
					arrived: this.duplicateOf(existing, agentId),
					hook: answer,
					capped: false
				};
			}

			const cap = issued.trust === 'instruction' ? (issued.dailyTurns ?? 0) : null;
			const capped = cap !== null && this.turnsToday(author, cap, input.at) >= cap;
			const status = cap === null ? null : capped ? 'refused' : 'delivered';
			const receipt = chainReceipt(
				{
					actor: author,
					verb: 'post',
					target: inboxTarget(agentId, id),
					targetVersion: 1,
					result: 'ok',
					contentHash
				},
				{ id: this.newId(), occurredAt: input.at, cause: null }
			);
			this.insertReceipt(receipt);
			const row = this.insertItem({
				id,
				draft,
				externalId,
				receivedAt: input.at.getTime(),
				causeId: null,
				seq: null,
				status,
				reason: capped && cap !== null ? hookCapReason(cap) : null,
				receiptId: receipt.id
			});
			if (status === 'delivered') this.arriveRows.set(id, this.written - start);
			return {
				ok: true,
				arrived: { item: toItem(row, agentId), receipt, duplicate: false },
				hook: answer,
				capped
			};
		});
	}

	/**
	 * How many turns a hook started today (UTC), up to `cap`, read from `item_author_idx`: at most
	 * `cap` rows, newest first, and no row written. A delivery stored over the cap means the cap was
	 * reached; every other status counts, a turn refused or failed included, because it was started.
	 */
	private turnsToday(author: string, cap: number, at: Date): number {
		if (cap <= 0) return 0;
		const since = startOfDayUtc(at);
		const capReason = hookCapReason(cap);
		const rows = this.sql
			.exec<Pick<ItemRow, 'status' | 'reason' | 'received_at'>>(
				`SELECT status, reason, received_at FROM item WHERE author = ? ORDER BY n DESC LIMIT ?`,
				author,
				cap
			)
			.toArray();
		let turns = 0;
		for (const row of rows) {
			if (row.received_at < since) break;
			if (row.status === 'refused' && row.reason === capReason) return cap;
			if (row.status !== null) turns++;
		}
		return turns;
	}

	private hookRow(id: string): HookRow | undefined {
		return this.sql.exec<HookRow>(`SELECT * FROM hook WHERE id = ?`, id).toArray()[0];
	}

	/**
	 * Records an issued hook with its `grant` receipt, whose content hash is the secret's, so the
	 * trail can prove which secret was in force without holding it. A repeat of the same id answers
	 * with the first. Null when the home was never born.
	 */
	async issueHook(
		issue: HookIssue
	): Promise<{ hook: IssuedHook; secret: string; receipt: Receipt } | null> {
		const profile = this.profileRow();
		if (!profile) return null;
		const existing = this.hookRow(issue.id);
		if (existing) {
			const receipt = this.receiptRow(existing.receipt_id);
			if (receipt) {
				return { hook: toHook(existing), secret: existing.secret, receipt: toReceipt(receipt) };
			}
		}
		const receipt = chainReceipt(
			{
				actor: issue.actor,
				verb: 'grant',
				target: hookTarget(profile.agent_id, issue.id),
				targetVersion: 1,
				result: 'ok',
				contentHash: await sha256(issue.secret)
			},
			{ id: this.newId(), occurredAt: issue.at, cause: null }
		);
		const instruction = issue.trust === 'instruction';
		const scope: HookScope | null = instruction
			? { tools: issue.tools, places: issue.places }
			: null;
		this.storage.transactionSync(() => {
			this.insertReceipt(receipt);
			this.sql.exec(
				`INSERT INTO hook (id, given_to, label, trust, scope, daily_turns, scheme, secret,
				 issued_at, revoked_at, receipt_id) VALUES (?, ?, ?, ?, ?, ?, 'v1', ?, ?, NULL, ?)`,
				issue.id,
				issue.givenTo,
				issue.label,
				issue.trust,
				scope ? JSON.stringify(scope) : null,
				instruction ? (issue.dailyTurns ?? hookRules.dailyTurns.default) : null,
				issue.secret,
				issue.at.getTime(),
				receipt.id
			);
		});
		return { hook: toHook(this.hookRow(issue.id)!), secret: issue.secret, receipt };
	}

	/**
	 * Every hook, revoked ones included, newest first, with no secret: each with the turns it started
	 * today and its last delivery, read from `item_author_idx`. Writes nothing.
	 */
	hooks(cursor: string | null, limit: number, now: Date): Page<ListedHook> {
		const after = decodeCursor(cursor);
		const rows = after
			? this.sql
					.exec<HookRow>(
						`SELECT * FROM hook WHERE issued_at < ? OR (issued_at = ? AND id < ?)
						 ORDER BY issued_at DESC, id DESC LIMIT ?`,
						after.at.getTime(),
						after.at.getTime(),
						after.id,
						limit + 1
					)
					.toArray()
			: this.sql
					.exec<HookRow>(`SELECT * FROM hook ORDER BY issued_at DESC, id DESC LIMIT ?`, limit + 1)
					.toArray();
		const listed = rows.map((row): ListedHook => {
			const hook = toHook(row);
			// The legacy hook's deliveries are authored by whatever source each one named.
			if (hook.scheme === 'legacy') return { ...hook, turnsToday: 0, lastDeliveryAt: null };
			const author = hookAuthor(hook);
			const last = this.sql
				.exec<{
					received_at: number;
				}>(`SELECT received_at FROM item WHERE author = ? ORDER BY n DESC LIMIT 1`, author)
				.toArray()[0];
			return {
				...hook,
				turnsToday: hook.dailyTurns ? this.turnsToday(author, hook.dailyTurns, now) : 0,
				lastDeliveryAt: last ? new Date(last.received_at) : null
			};
		});
		return pageFrom(listed, limit, (hook) => ({ at: hook.issuedAt, id: hook.id }));
	}

	/**
	 * Takes a hook back at once, with a `revoke` receipt; its earlier items stay. Revoking the legacy
	 * hook also deletes the pre-stage-7 secret row. Revoking a revoked hook changes nothing and
	 * answers with no new receipt. Null when there is no such hook.
	 */
	async revokeHook(
		id: string,
		change: { actor: string; at: Date }
	): Promise<{ hook: IssuedHook; receipt: Receipt | null } | null> {
		const profile = this.profileRow();
		const row = this.hookRow(id);
		if (!profile || !row) return null;
		if (row.revoked_at !== null) return { hook: toHook(row), receipt: null };

		const receipt = chainReceipt(
			{
				actor: change.actor,
				verb: 'revoke',
				target: hookTarget(profile.agent_id, id),
				targetVersion: 2,
				result: 'ok',
				contentHash: await sha256(row.secret)
			},
			{ id: this.newId(), occurredAt: change.at, cause: null }
		);
		return this.storage.transactionSync(() => {
			const current = this.hookRow(id)!;
			if (current.revoked_at !== null) return { hook: toHook(current), receipt: null };
			this.insertReceipt(receipt);
			this.sql.exec(`UPDATE hook SET revoked_at = ? WHERE id = ?`, change.at.getTime(), id);
			if (id === legacyHookId) {
				this.sql.exec(`DELETE FROM secret WHERE name = ?`, hookSecretName);
			}
			return { hook: toHook(this.hookRow(id)!), receipt };
		});
	}

	/** The hook migration 9 made from the pre-stage-7 secret, for its admin. Null when none. */
	legacyHook(): LegacyHook | null {
		const row = this.hookRow(legacyHookId);
		if (!row) return null;
		return {
			secret: row.secret,
			createdAt: new Date(row.issued_at),
			revokedAt: row.revoked_at === null ? null : new Date(row.revoked_at)
		};
	}

	/**
	 * Every channel, newest first. No page reads more than `inboxRules.pageReadMax` rows, however
	 * rare what it looks for (scan-budget.md, fixes 5 and 6):
	 *
	 * - No filter: one range read of the arrival order; with `q`, FTS5 walks its matches newest first
	 *   and the item table is read by rowid for each.
	 * - An author or a locale (and `channel=chat`, which is the chat locale): that index drives, one
	 *   entry at a time, newest first, and at most `pageReadMax` of them a page. A search then probes
	 *   FTS5 for each entry with exact terms (a prefix would load the term's whole doclist each time).
	 * - Any other channel: it has no index, so a page reads the `pageReadMax` newest items below the
	 *   cursor, and with `q` probes FTS5 for each of them with exact terms.
	 *
	 * A capped page that found fewer than `limit` still returns a cursor when there is more to read,
	 * so paging goes on past a stretch with no match.
	 */
	inbox(query: InboxQuery): Page<InboxEntry> {
		const profile = this.profileRow();
		if (!profile) return { items: [], next: null };

		const before = decodeArrival(query.before);
		const take = query.limit + 1;
		const locale = query.locale ?? (query.channel === 'chat' ? chatLocale : null);
		const driver: { column: 'author' | 'locale'; value: string } | null = query.author
			? { column: 'author', value: query.author }
			: locale
				? { column: 'locale', value: locale }
				: null;
		// A search with any filter probes FTS5 once per candidate, so its terms are exact (a prefix
		// probe loads the term's whole doclist each time). Unfiltered, the last term is a prefix.
		const filtered = driver !== null || query.channel !== null;
		const match = query.q ? ftsQueryOf(query.q, { prefix: !filtered }) : null;
		const snippet = `snippet(item_fts, -1, ?, ?, '…', 16) AS snippet`;
		const snippetBindings = match ? [snippetOpen, snippetClose] : [];

		// Conditions on the item row itself, checked as each candidate is read.
		const where: string[] = [];
		const bindings: SqlValue[] = [];
		if (query.channel) {
			where.push('i.channel = ?');
			bindings.push(query.channel);
		}
		if (query.author && driver?.column !== 'author') {
			where.push('i.author = ?');
			bindings.push(query.author);
		}
		if (locale && driver?.column !== 'locale') {
			where.push('i.locale = ?');
			bindings.push(locale);
		}

		const page = (rows: EntryRow[], more: () => number | null): Page<InboxEntry> => {
			const shown = rows.slice(0, query.limit);
			const next = rows.length > query.limit ? shown[shown.length - 1].n : more();
			return {
				items: shown.map((row) => toEntry(row, profile.agent_id)),
				next: next === null ? null : encodeArrival(next)
			};
		};

		if (driver) {
			const window = `(SELECT n FROM item WHERE ${driver.column} = ? AND n < ?
				ORDER BY n DESC LIMIT ${inboxRules.pageReadMax})`;
			const upper = before > 0 ? before : Number.MAX_SAFE_INTEGER;
			if (match) {
				where.push('item_fts MATCH ?');
				bindings.push(match);
			}
			const rows = this.sql
				.exec<EntryRow>(
					`SELECT ${entryColumns}${match ? `, ${snippet}` : ''}
					 FROM ${window} w
					 ${match ? 'CROSS JOIN item_fts ON item_fts.rowid = w.n' : ''}
					 CROSS JOIN item i ON i.n = w.n
					 ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
					 ORDER BY w.n DESC LIMIT ?`,
					...snippetBindings,
					driver.value,
					upper,
					...bindings,
					take
				)
				.toArray();
			// A short page read the whole window: the next one starts below it, if anything is there.
			return page(rows, () => {
				const [read] = this.sql
					.exec<{ floor: number | null; seen: number }>(
						`SELECT MIN(n) AS floor, COUNT(*) AS seen FROM ${window}`,
						driver.value,
						upper
					)
					.toArray();
				if (!read || read.floor === null || read.seen < inboxRules.pageReadMax) return null;
				const below = this.sql
					.exec(
						`SELECT 1 AS found FROM item WHERE ${driver.column} = ? AND n < ? LIMIT 1`,
						driver.value,
						read.floor
					)
					.toArray();
				return below.length > 0 ? read.floor : null;
			});
		}

		if (query.channel) {
			// No index for a channel: read a window of the newest items below the cursor.
			const upper =
				before > 0
					? before
					: Number(
							this.sql
								.exec<{ top: number }>(`SELECT COALESCE(MAX(n), 0) + 1 AS top FROM item`)
								.toArray()[0].top
						);
			const floor = Math.max(upper - inboxRules.pageReadMax, 1);
			where.push('i.n < ?', 'i.n >= ?');
			bindings.push(upper, floor);
			// FTS5 does not stop at a rowid range, so a search here probes it for each item in the
			// window instead, with exact terms, as under an author or a locale.
			if (match) {
				where.push('item_fts MATCH ?');
				bindings.push(match);
			}
			const rows = this.sql
				.exec<EntryRow>(
					`SELECT ${entryColumns}${match ? `, ${snippet}` : ''} FROM item i
					 ${match ? 'CROSS JOIN item_fts ON item_fts.rowid = i.n' : ''}
					 WHERE ${where.join(' AND ')} ORDER BY i.n DESC LIMIT ?`,
					...snippetBindings,
					...bindings,
					take
				)
				.toArray();
			return page(rows, () => (floor > 1 ? floor : null));
		}

		if (match) {
			const rows = this.sql
				.exec<EntryRow>(
					`SELECT ${entryColumns}, ${snippet}
					 FROM item_fts JOIN item i ON i.n = item_fts.rowid
					 WHERE item_fts MATCH ? ${before > 0 ? 'AND item_fts.rowid < ?' : ''}
					 ORDER BY item_fts.rowid DESC LIMIT ?`,
					...snippetBindings,
					match,
					...(before > 0 ? [before] : []),
					take
				)
				.toArray();
			return page(rows, () => null);
		}
		const rows = this.sql
			.exec<EntryRow>(
				`SELECT ${entryColumns} FROM item i ${before > 0 ? 'WHERE i.n < ?' : ''}
				 ORDER BY i.n DESC LIMIT ?`,
				...(before > 0 ? [before] : []),
				take
			)
			.toArray();
		return page(rows, () => null);
	}

	private entries(where: string, ...bindings: SqlValue[]): InboxEntry[] {
		const agentId = this.profileRow()?.agent_id ?? '';
		return this.sql
			.exec<EntryRow>(`SELECT ${entryColumns} FROM item i ${where}`, ...bindings)
			.toArray()
			.map((row) => toEntry(row, agentId));
	}

	/** One item and the graph one hop around it. A handful of indexed reads; null when absent. */
	item(id: string): ItemView | null {
		const profile = this.profileRow();
		const row = this.itemRow(id);
		if (!profile || !row) return null;
		const sql = this.sql;
		const key = itemKey(row.id);
		const limit = inboxRules.relatedMax;

		const explicit = sql
			.exec<EdgeRow>(
				`SELECT from_key, kind, to_key, item_id, created_at FROM edge WHERE from_key = ?`,
				key
			)
			.toArray()
			.map(toEdge);
		const caused = this.entries(`WHERE i.cause_id = ? ORDER BY i.n DESC LIMIT ?`, row.id, limit);
		// Replies name this item by its Message-ID (`email:<id>`), which may have arrived before or
		// after it. The edge index finds them either way.
		const replies = row.external_id
			? this.entries(
					`JOIN edge e ON e.item_id = i.id
					 WHERE e.to_key = ? AND e.kind = 'reply-to' ORDER BY i.n DESC LIMIT ?`,
					`email:${row.external_id}`,
					limit
				)
			: [];
		const at = new Date(row.received_at);
		const edges = [
			{ from: key, kind: 'from', to: row.author, itemId: row.id, createdAt: at },
			{ from: key, kind: 'in-locale', to: row.locale, itemId: row.id, createdAt: at },
			...(row.cause_id
				? [
						{
							from: key,
							kind: 'caused-by',
							to: itemKey(row.cause_id),
							itemId: row.id,
							createdAt: at
						}
					]
				: []),
			...explicit,
			...caused.map((entry) => ({
				from: itemKey(entry.id),
				kind: 'caused-by',
				to: key,
				itemId: entry.id,
				createdAt: entry.receivedAt
			})),
			...replies.map((entry) => ({
				from: itemKey(entry.id),
				kind: 'reply-to',
				to: `email:${row.external_id}`,
				itemId: entry.id,
				createdAt: entry.receivedAt
			}))
		];

		const keys = [...new Set([row.author, row.locale, ...explicit.map((edge) => edge.to)])].filter(
			(value) => !value.startsWith('item:')
		);
		const entities = sql
			.exec<EntityRow>(
				`SELECT key, label, first_seen FROM entity
				 WHERE key IN (${keys.map(() => '?').join(', ')})`,
				...keys
			)
			.toArray()
			.map((entity) => toEntity(entity, this.entitySeen(entity.key)));

		const receipt = this.receiptRow(row.receipt_id);
		return {
			item: toItem(row, profile.agent_id),
			receipt: receipt ? toReceipt(receipt) : null,
			edges,
			entities,
			extraction: this.recall.itemExtraction(row),
			recall: this.itemRecall(row),
			thread: this.entries(`WHERE i.locale = ? ORDER BY i.n DESC LIMIT ?`, row.locale, limit),
			causedBy: row.cause_id ? (this.entries(`WHERE i.id = ?`, row.cause_id)[0] ?? null) : null,
			replies,
			caused: {
				items: caused,
				receipts: sql
					.exec<ReceiptRow>(
						`SELECT ${receiptColumns} FROM receipt WHERE cause_id = ?
						 ORDER BY occurred_at DESC, id DESC LIMIT ?`,
						row.receipt_id,
						limit
					)
					.toArray()
					.map(toReceipt)
			}
		};
	}

	/** The interpret seam: items past the watermark, oldest first. Reads only; arrival writes nothing. */
	uninterpreted(limit: number = recallRules.batch): (Item & { n: number })[] {
		const profile = this.profileRow();
		if (!profile) return [];
		return this.sql
			.exec<ItemRow>(
				`SELECT ${itemColumns} FROM item WHERE n > ? ORDER BY n LIMIT ?`,
				this.metaValue(recallMeta.interpretedThrough),
				limit
			)
			.toArray()
			.map((row) => ({ ...toItem(row, profile.agent_id), n: row.n }));
	}

	/**
	 * When the alarm is next due for the interpret seam (recall R1), epoch ms, or null when nothing
	 * waits past `interpreted_through`: at once for a full batch, otherwise the oldest item's
	 * arrival plus `delayMs`. Reads at most a batch of `n` and arrival times; writes nothing.
	 */
	interpretDue(delayMs: number): number | null {
		const rows = this.sql
			.exec<{ received_at: number }>(
				`SELECT received_at FROM item WHERE n > ? ORDER BY n LIMIT ?`,
				this.metaValue(recallMeta.interpretedThrough),
				recallRules.batch
			)
			.toArray();
		if (rows.length === 0) return null;
		return handOnDue(
			rows.map((row) => ({ receivedAt: new Date(row.received_at) })),
			delayMs
		);
	}

	/** The extractor version batches are handed on at (`meta`, default 1). */
	extractorVersion(): number {
		return this.metaValue(recallMeta.extractorVersion) || recallRules.extractorVersion;
	}

	/**
	 * Moves the watermark forward once a batch has been handed on. Never backwards. With `passed`,
	 * the range had nothing to extract and was not sent: in the same transaction its day marks are
	 * written and `extracted_through` moves over it by the contiguous rule (recall R1).
	 */
	interpreted(through: number, passed?: { readonly from: number; readonly to: number }): void {
		this.storage.transactionSync(() => {
			if (through > this.metaValue(recallMeta.interpretedThrough)) {
				this.setMeta(recallMeta.interpretedThrough, through);
			}
			if (passed) this.recall.passWithout(passed);
		});
	}

	/** Whether nothing handed on is still out: every handed-on item is written back. */
	extractionCaughtUp(): boolean {
		return this.recall.watermark().through >= this.metaValue(recallMeta.interpretedThrough);
	}

	// Recall (R1). The extraction consumer's one read and one write, through `ExtractHomes`, and the
	// read methods R2's tools will wrap. See `recall-store.ts`.

	extractionBatch(pointer: ExtractPointer): ExtractionBatch | null {
		return this.recall.extractionBatch(pointer);
	}

	recordExtraction(write: ExtractionWrite): RecordedExtraction | null {
		return this.recall.recordExtraction(write);
	}

	resolve(name: string, cap?: number): RecallPage<RecallNode> {
		return this.recall.resolve(name, cap);
	}

	claims(
		subject: number,
		predicate: string,
		window: Window | null = null,
		current = true,
		cap?: number
	) {
		return this.recall.claims(subject, predicate, window, current, cap);
	}

	claimsAbout(
		object: number,
		predicate: string,
		window: Window | null = null,
		current = true,
		cap?: number
	) {
		return this.recall.claimsAbout(object, predicate, window, current, cap);
	}

	tail(terms: readonly string[], limit?: number): Tail {
		return this.recall.tail(terms, limit);
	}

	dayBounds(window: Window): DayBounds {
		return this.recall.dayBounds(window);
	}

	delivered(id: string): void {
		this.sql.exec('DELETE FROM outbox WHERE id = ?', id);
	}

	// --- recall R2 ---------------------------------------------------------------------------------

	/** A reply's `meta.recall` with its pointers read by id (point reads, at most 12). */
	private itemRecall(row: ItemRow): ItemView['recall'] {
		const meta = row.meta ? (JSON.parse(row.meta) as { recall?: TurnRecall }) : null;
		const recall = meta?.recall;
		if (!recall || !Array.isArray(recall.calls)) return null;
		const ids = Array.isArray(recall.reads)
			? recall.reads.filter(Number.isSafeInteger).slice(0, turnToolRules.recallCalls)
			: [];
		return {
			steps: recall.steps,
			calls: recall.calls,
			reads: ids.length > 0 ? this.answers.pointerViews(ids) : []
		};
	}

	/**
	 * One recall call of a turn (seam 4): the answer, with what it read. Read-only: it writes no
	 * row. `recall_off` when the owner turned recall off. Null when the home has no owner.
	 */
	recallAnswer(call: RecallCall): RecallReply | null {
		if (!this.agentId()) return null;
		const read = this.readCount;
		const written = this.written;
		const answered = this.answers.answer(call);
		return {
			answer: answered.answer,
			tainted: answered.tainted,
			meter: {
				...this.meterSince(written),
				rowsRead: this.readCount - read,
				rows: answered.rows
			}
		};
	}

	/**
	 * A thread a turn read (decision 6): its pointer and topics, once per (turn, address, version),
	 * in one transaction. Writes nothing and answers null when recall is off, or when the home has no
	 * owner. Publishes nothing: no chat row changes.
	 */
	recordRead(read: ReadRecord): RecordedRead | null {
		const profile = this.profileRow();
		if (!profile || !this.recall.settings().on) return null;
		return this.storage.transactionSync(() => {
			const from = this.written;
			const root = this.itemRow(read.turn);
			let nodeId = 0;
			const allocate = () => {
				if (nodeId === 0) {
					const [{ id }] = this.sql
						.exec<{ id: number }>(
							`SELECT COALESCE(MAX(id), 0) AS id FROM entity WHERE id IS NOT NULL`
						)
						.toArray();
					nodeId = Number(id);
				}
				return ++nodeId;
			};
			const recorded = this.answers.recordRead(
				read,
				root?.received_at ?? read.at.getTime(),
				allocate
			);
			if (!recorded) return null;
			return { ...recorded, meter: this.meterSince(from) };
		});
	}

	/** The owner's recall settings, and how far remembering has got (the Memory page). Reads only. */
	recallStatus(now: Date = new Date()): RecallStatus {
		const stored = this.recall.settings();
		const mark = this.recall.watermark();
		const backlog = this.recall.backlog();
		const timeOf = (n: number) =>
			n > 0
				? this.sql
						.exec<{ received_at: number }>(`SELECT received_at FROM item WHERE n = ?`, n)
						.toArray()[0]?.received_at
				: undefined;
		const through = timeOf(mark.through);
		const [{ newest }] = this.sql
			.exec<{ newest: number | null }>(`SELECT MAX(n) AS newest FROM item`)
			.toArray();
		const items = backlog.items ?? 0;
		const paused =
			backlog.pausedUntil !== null &&
			backlog.pausedUntil > now.getTime() &&
			(backlog.pausedSettings === null || backlog.pausedSettings === (stored.updatedAt ?? 0));
		return {
			settings: recallSettingsOf(stored),
			updatedAt: stored.updatedAt === null ? null : new Date(stored.updatedAt).toISOString(),
			updatedBy: stored.updatedBy,
			remembered: {
				through: through === undefined ? null : new Date(through).toISOString(),
				waiting: Math.max(0, Number(newest ?? 0) - mark.through)
			},
			history: {
				items,
				remaining: this.recall.back(mark) <= 1 ? 0 : Math.max(0, items - (mark.done ?? 0)),
				pausedUntil: paused ? new Date(backlog.pausedUntil!).toISOString() : null
			}
		};
	}

	/** The settings as stored, for the policy's callers (the alarm, the item view). One point read. */
	recallSettings(): StoredRecallSettings {
		return this.recall.settings();
	}

	/**
	 * An admin's change to the recall settings (the route checked `agent: manage`): 1 row. A `content`
	 * channel turned on starts after the newest item now. Null when the home has no owner.
	 */
	changeRecall(change: RecallChange, by: string, at: Date): RecallStatus | null {
		if (!this.profileRow()) return null;
		this.storage.transactionSync(() => {
			const [{ newest }] = this.sql
				.exec<{ newest: number | null }>(`SELECT MAX(n) AS newest FROM item`)
				.toArray();
			this.recall.setSettings(
				changeRecallSettings(this.recall.settings(), change, {
					newest: Number(newest ?? 0),
					at: at.getTime(),
					by
				})
			);
		});
		return this.recallStatus(at);
	}

	/** What the backlog hands on next (decision 14). Reads only. */
	backlogStep(now: number): BacklogStep {
		return this.recall.backlogStep(now);
	}

	/** The items of a backlog range, oldest first, at most a batch, as the interpreter takes them. */
	itemsBetween(from: number, to: number): (Item & { n: number })[] {
		const profile = this.profileRow();
		if (!profile) return [];
		return this.sql
			.exec<ItemRow>(
				`SELECT ${itemColumns} FROM item WHERE n >= ? AND n <= ? ORDER BY n LIMIT ?`,
				from,
				to,
				recallRules.batch
			)
			.toArray()
			.map((row) => ({ ...toItem(row, profile.agent_id), n: row.n }));
	}

	backlogHanded(step: { kind: 'gap' | 'history'; from: number; to: number }, now: number): void {
		this.storage.transactionSync(() => this.recall.backlogHanded(step, now));
	}

	passBacklog(range: { readonly from: number; readonly to: number }): void {
		this.recall.passBacklog(range);
	}

	countBacklog(): void {
		this.recall.countBacklog();
	}

	/**
	 * Test only (`loadRecallFixture`; the home refuses it unless `APP_ENV` is `test`): runs the
	 * fixture's loader against this home's real write paths. `load` is the fixture's
	 * (`recall-fixture.testing.ts`), handed in so no production path imports it.
	 */
	async loadRecallFixture(
		options: RecallFixtureOptions,
		load: (home: FixtureHome, options: RecallFixtureOptions) => Promise<LoadedRecallFixture>
	): Promise<LoadedRecallFixture | null> {
		const profile = this.profileRow();
		if (!profile) return null;
		const newest = () =>
			Number(
				this.sql.exec<{ newest: number | null }>(`SELECT MAX(n) AS newest FROM item`).toArray()[0]
					.newest ?? 0
			);
		const home: FixtureHome = {
			agentId: profile.agent_id,
			version: this.extractorVersion(),
			arrive: async (draft, at) => {
				const arrived = await this.arrive({ draft, at });
				if (!arrived) throw new Error('The fixture home was never born.');
				const row = this.itemRow(arrived.item.id)!;
				return { id: row.id, n: row.n, receiptId: row.receipt_id };
			},
			extractionBatch: (pointer) => this.extractionBatch(pointer),
			recordExtraction: (write) => this.recordExtraction(write),
			recordRead: (read) => this.recordRead(read),
			newest,
			mark: (marks) =>
				this.storage.transactionSync(() => {
					this.setMeta(recallMeta.interpretedThrough, marks.through);
					if (marks.extractedThrough !== undefined) {
						const mark = this.recall.watermark();
						this.setMeta(
							recallMeta.extractedThrough,
							watermarkValue({ ...mark, through: marks.extractedThrough })
						);
					}
					if (marks.recallSince !== undefined) {
						this.setMeta(recallMeta.recallSince, marks.recallSince);
					}
				}),
			countedHistory: (items) =>
				this.setMeta(recallMeta.backlog, JSON.stringify({ ...emptyBacklog, items, counted: 0 })),
			challengeAction: async (action) => {
				const input: ActionInput = {
					tool: 'post',
					placeId: placeIdOf(action.destination as PlaceKey),
					threadId: null,
					title: null,
					body: action.body
				};
				const inputHash = await sha256(canonicalInput(input));
				this.sql.exec(
					`INSERT INTO action (id, message_id, cause_receipt_id, initiator, tool, destination,
					 visibility, input, input_hash, tainted, status, reason, result, receipt_id, created_at,
					 updated_at, cites) VALUES (?, ?, ?, ?, 'post', ?, NULL, ?, ?, 1, 'completed', NULL, NULL,
					 NULL, ?, ?, ?)`,
					action.id,
					action.messageId,
					action.causeReceiptId,
					action.initiator,
					action.destination,
					canonicalInput(input),
					inputHash,
					action.at,
					action.at,
					citesValue(action.cites)
				);
			}
		};
		return load(home, options);
	}

	/** The consumer could not extract a backlog batch: 0 or 1 row (`ExtractHomes.extractionRefused`). */
	extractionRefused(
		pointer: ExtractPointer,
		reason: 'budget_used' | 'no_key' | 'failed',
		at: Date
	): void {
		this.recall.extractionRefused(pointer, reason, at.getTime());
	}
}

function uniqueEdges(edges: readonly EdgeDraft[]): EdgeDraft[] {
	const seen = new Set<string>();
	const unique: EdgeDraft[] = [];
	for (const edge of edges) {
		const key = `${edge.kind}\u0000${edge.to}`;
		if (seen.has(key) || unique.length >= inboxRules.edgesMax) continue;
		seen.add(key);
		unique.push(edge);
	}
	return unique;
}

/**
 * The entity keys an item names, each once, with the label the item gives it: its author, its
 * locale, and its explicit edges' targets. A reply-to target names another message, not a node.
 */
function entityLabels(draft: ItemDraft, edges: readonly EdgeDraft[]): Map<string, string | null> {
	const labels = new Map<string, string | null>([[draft.author, draft.authorLabel ?? null]]);
	labels.set(draft.locale, labels.get(draft.locale) ?? null);
	for (const edge of edges) {
		if (edge.kind === 'reply-to') continue;
		labels.set(edge.to, labels.get(edge.to) ?? draft.labels?.[edge.to] ?? null);
	}
	return labels;
}
