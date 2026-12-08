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

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.store = new PlaceStore(ctx.storage);
		ctx.blockConcurrencyWhile(async () => {
			this.store.migrate();
		});
	}

	async open(opening: PlaceOpening) {
		return this.store.open(opening);
	}

	async profile() {
		return this.store.profile();
	}

	async threads(cursor: string | null, limit: number) {
		return this.store.threads(cursor, limit);
	}

	async thread(threadId: string, cursor: string | null, limit: number) {
		return this.store.thread(threadId, cursor, limit);
	}

	async startThread(start: ThreadStart) {
		return this.store.startThread(start);
	}

	async reply(reply: Reply) {
		return this.store.reply(reply);
	}

	async receipts(limit: number) {
		return this.store.receipts(limit);
	}
}
