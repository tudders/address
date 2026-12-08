import { DurableObject } from 'cloudflare:workers';

import { addressOf, type AgentProfile } from '../../domain/agent';
import { chainReceipt, type Receipt } from '../../domain/receipt';
import type { HomeBirth } from '../../ports/agent-homes';

// One agent's private home (ADR 0004). Its SQLite database is the source of truth for everything
// that happens to and by the agent. The object is single-threaded, so receipts are ordered without
// locks, and it costs nothing while idle.
//
// The schema is created with IF NOT EXISTS on construction. When the home grows a second schema
// version this becomes an ordered migration list keyed by a stored version number.

const schema = `
CREATE TABLE IF NOT EXISTS profile (
	agent_id TEXT PRIMARY KEY,
	handle TEXT NOT NULL,
	name TEXT NOT NULL,
	purpose TEXT NOT NULL,
	version INTEGER NOT NULL,
	born_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);
-- Append-only. A receipt is never updated or deleted.
CREATE TABLE IF NOT EXISTS receipt (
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
);
CREATE INDEX IF NOT EXISTS receipt_occurred_at_idx ON receipt (occurred_at);
`;

type ProfileRow = {
	agent_id: string;
	handle: string;
	name: string;
	purpose: string;
	version: number;
	born_at: number;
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
};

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
		signature: row.signature
	};
}

async function sha256(value: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return `sha256:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export class AgentHome extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		ctx.blockConcurrencyWhile(async () => {
			ctx.storage.sql.exec(schema);
		});
	}

	async birth(birth: HomeBirth): Promise<Receipt> {
		const sql = this.ctx.storage.sql;
		const existing = sql.exec<ProfileRow>('SELECT * FROM profile LIMIT 1').toArray()[0];
		if (existing) {
			if (existing.agent_id !== birth.agentId) {
				throw new Error('This home already belongs to another agent.');
			}
			// A retried birth: answer with the receipt already written, never a second one.
			const first = sql
				.exec<ReceiptRow>(
					`SELECT * FROM receipt WHERE verb = 'create' AND target = ? ORDER BY occurred_at LIMIT 1`,
					addressOf(birth.handle)
				)
				.toArray()[0];
			if (first) return toReceipt(first);
		}

		const constitution = { handle: birth.handle, name: birth.name, purpose: birth.purpose };
		const receipt = chainReceipt(
			{
				actor: birth.actor,
				verb: 'create',
				target: addressOf(birth.handle),
				targetVersion: 1,
				result: 'ok',
				contentHash: await sha256(JSON.stringify(constitution))
			},
			{ id: crypto.randomUUID(), occurredAt: birth.bornAt, cause: null }
		);

		// Both rows or neither: a home with a profile but no birth receipt would be an agent with no
		// account of how it came to exist.
		this.ctx.storage.transactionSync(() => {
			if (!existing) {
				sql.exec(
					`INSERT INTO profile (agent_id, handle, name, purpose, version, born_at, updated_at)
					 VALUES (?, ?, ?, ?, 1, ?, ?)`,
					birth.agentId,
					birth.handle,
					birth.name,
					birth.purpose,
					birth.bornAt.getTime(),
					birth.bornAt.getTime()
				);
			}
			sql.exec(
				`INSERT INTO receipt (id, actor, verb, target, target_version, result, content_hash,
				 occurred_at, cause_id, root_cause_id, depth, witness, signature)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
				receipt.signature
			);
		});

		return receipt;
	}

	async profile(): Promise<AgentProfile | null> {
		const row = this.ctx.storage.sql.exec<ProfileRow>('SELECT * FROM profile LIMIT 1').toArray()[0];
		if (!row) return null;
		return {
			agentId: row.agent_id,
			handle: row.handle,
			address: addressOf(row.handle),
			name: row.name,
			purpose: row.purpose,
			version: row.version,
			bornAt: new Date(row.born_at)
		};
	}

	async trail(limit: number): Promise<Receipt[]> {
		return this.ctx.storage.sql
			.exec<ReceiptRow>('SELECT * FROM receipt ORDER BY occurred_at DESC, id DESC LIMIT ?', limit)
			.toArray()
			.map(toReceipt);
	}
}
