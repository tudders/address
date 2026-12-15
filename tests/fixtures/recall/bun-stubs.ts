// For `bun scripts/recall-answer-eval.ts` only. The answer eval runs the turns consumer
// (`composition/turns.ts`) in Bun, outside SvelteKit and workerd, and that file's imports reach three
// modules only those provide. None is used on the eval's path (no request, no route, no Durable
// Object), so each is a stand-in that fails loudly if it ever is. Register before importing the
// harness: `await import('./answer-home')` after this module has run.

import { plugin } from 'bun';

plugin({
	name: 'recall-answer-eval stand-ins',
	setup(build) {
		build.module('$app/server', () => ({
			loader: 'object',
			exports: {
				getRequestEvent: () => {
					throw new Error('No request in the answer eval.');
				}
			}
		}));
		build.module('$app/paths', () => ({
			loader: 'object',
			exports: { base: '', assets: '', resolve: (path: string) => path }
		}));
		build.module('cloudflare:workers', () => ({
			loader: 'object',
			exports: { DurableObject: class {}, WorkerEntrypoint: class {}, env: {} }
		}));
	}
});
