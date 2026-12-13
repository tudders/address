import { DatabaseSync } from 'node:sqlite';

import type { LiveFrame } from '../../domain/live';
import type { AgentStorage } from './agent-store';
import type { LiveSocket, LiveSocketHost } from './live-sockets';

// For tests only. The AgentHome Durable Object is a thin RPC shell over AgentStore, so tests run the
// store's real SQL against Node's SQLite, standing in for Durable Object storage's `sql.exec` and
// `transactionSync`, with the same engine (FTS5 included) as the Workers runtime.
//
// `rowsWritten` is SQLite's change count for the statement (or the rows a `RETURNING` statement
// gave back), which is close to, not the same as, what Durable Objects bill: the platform also counts
// index and trigger writes. Good enough for tests that the meters move; the real numbers come from
// preview.
export function memoryStorage(db = new DatabaseSync(':memory:')): AgentStorage & {
	db: DatabaseSync;
	/** Every statement the store ran, with what it wrote, so a test can see which ones wrote. */
	statements: { query: string; bindings: (string | number | null)[]; rowsWritten: number }[];
} {
	const statements: { query: string; bindings: (string | number | null)[]; rowsWritten: number }[] =
		[];
	return {
		db,
		statements,
		sql: {
			exec<T>(query: string, ...bindings: (string | number | null)[]) {
				const statement = db.prepare(query);
				let rowsWritten = 0;
				let rows: T[];
				if (statement.columns().length > 0) {
					rows = statement.all(...bindings) as T[];
					if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(query)) rowsWritten = rows.length;
				} else {
					rowsWritten = Number(statement.run(...bindings).changes);
					rows = [];
				}
				statements.push({ query, bindings, rowsWritten });
				return { toArray: () => rows, rowsWritten };
			},
			get databaseSize() {
				const page = db.prepare('PRAGMA page_size').get() as { page_size: number };
				const count = db.prepare('PRAGMA page_count').get() as { page_count: number };
				return page.page_size * count.page_count;
			}
		} as AgentStorage['sql'],
		transactionSync(closure) {
			db.exec('BEGIN');
			try {
				const result = closure();
				db.exec('COMMIT');
				return result;
			} catch (error) {
				db.exec('ROLLBACK');
				throw error;
			}
		}
	};
}

/** One side of a live socket as a test sees it: what the home sent it, and how it was closed. */
export interface FakeSocket extends LiveSocket {
	readonly tags: readonly string[];
	/** Every frame sent, parsed. */
	readonly frames: LiveFrame[];
	closed: { code: number | undefined; reason: string | undefined } | null;
	readyState: number;
}

/**
 * For tests only: the set of hibernatable sockets a Durable Object holds (`ctx.acceptWebSocket`,
 * `ctx.getWebSockets`), standing in for `DurableObjectState`. An attachment is copied through JSON,
 * as the runtime serialises it, so a test sees what would survive hibernation. With `linger`, a
 * closed socket stays listed in the closing state, as the runtime may list one for a moment.
 */
export function memorySockets(options: { linger?: boolean } = {}): LiveSocketHost<FakeSocket> & {
	readonly accepted: FakeSocket[];
	/** A socket not yet accepted, as `new WebSocketPair()` makes one. */
	socket(): FakeSocket;
} {
	const accepted: FakeSocket[] = [];
	const listed = (socket: FakeSocket) => socket.closed === null || options.linger === true;
	return {
		accepted,
		socket() {
			let attachment: string | null = null;
			const socket: FakeSocket = {
				tags: [],
				frames: [],
				closed: null,
				readyState: 1,
				send(message) {
					if (socket.closed) throw new TypeError('The socket is closed.');
					socket.frames.push(JSON.parse(message) as LiveFrame);
				},
				close(code, reason) {
					if (socket.closed) throw new TypeError('The socket is already closed.');
					socket.closed = { code, reason };
					socket.readyState = 2;
				},
				serializeAttachment(value) {
					attachment = JSON.stringify(value);
				},
				deserializeAttachment() {
					return attachment === null ? null : JSON.parse(attachment);
				}
			};
			return socket;
		},
		acceptWebSocket(socket, tags = []) {
			(socket as { tags: readonly string[] }).tags = tags;
			accepted.push(socket);
		},
		getWebSockets(tag) {
			return accepted.filter(
				(socket) => listed(socket) && (tag === undefined || socket.tags.includes(tag))
			);
		}
	};
}
