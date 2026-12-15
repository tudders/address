import { DurableObject } from 'cloudflare:workers';

import type { PlaceOpening, Reply, ThreadStart } from '../../ports/place-homes';
import { PlaceStore } from './place-store';

// One place's home (ADR 0004 §2, "Places"). Its SQLite database is the source of truth for the
// place's threads, posts, and receipts; the D1 directory only lists it. The object is
// single-threaded, so posts and receipts are ordered without locks, and it costs nothing while idle.
//
// The SQL lives in `PlaceStore` so it runs and is tested without the Workers runtime; this class is
// the RPC surface. Methods mirror the `PlaceHomes` port minus the place id, which names the object.
export class PlaceHome extends DurableObject<Env> {
	private readonly store: PlaceStore;
	/** False until the place is opened. An unopened name answers not found and stores nothing. */
	private born = false;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.store = new PlaceStore(ctx.storage);
		ctx.blockConcurrencyWhile(async () => {
			this.born = this.store.isBorn();
			// A born place brings its schema up to date; an unborn name stays empty (rule 11).
			if (this.born) this.store.migrate();
		});
	}

	async open(opening: PlaceOpening) {
		if (!this.born) {
			this.store.migrate();
			this.born = true;
		}
		return this.store.open(opening);
	}

	async profile() {
		return this.born ? this.store.profile() : null;
	}

	async threads(cursor: string | null, limit: number) {
		return this.born ? this.store.threads(cursor, limit) : { items: [], next: null };
	}

	async thread(
		threadId: string,
		cursor: string | null,
		limit: number,
		after: number | null = null
	) {
		return this.born ? this.store.thread(threadId, cursor, limit, after) : null;
	}

	// Posting needs an opened place; the store refuses one with no profile, as before.
	async startThread(start: ThreadStart) {
		if (!this.born) return this.unopened();
		return this.store.startThread(start);
	}

	async reply(reply: Reply) {
		if (!this.born) return this.unopened();
		return this.store.reply(reply);
	}

	async receipts(limit: number) {
		return this.born ? this.store.receipts(limit) : [];
	}

	private unopened(): never {
		throw new Error('This place has not been opened.');
	}
}
