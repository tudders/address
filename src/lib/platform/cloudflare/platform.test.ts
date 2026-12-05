import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let miniflare: Miniflare;

beforeAll(() => {
	miniflare = new Miniflare({
		compatibilityDate: '2026-07-10',
		compatibilityFlags: ['nodejs_compat'],
		modules: true,
		kvNamespaces: ['AUTH_KV'],
		r2Buckets: ['FILES'],
		d1Databases: ['DB'],
		durableObjects: { AUTH_RATE_LIMITER: 'AuthRateLimiter' },
		script: `
      export class AuthRateLimiter {
        constructor(state) { this.state = state; }
        async fetch() {
          const count = ((await this.state.storage.get('count')) ?? 0) + 1;
          await this.state.storage.put('count', count);
          return Response.json({ count });
        }
      }

      export default {
        async fetch(request, env) {
          await env.AUTH_KV.put('ready', 'yes');
          await env.FILES.put('ready.txt', 'yes');
          await env.DB.exec('CREATE TABLE IF NOT EXISTS health (value TEXT NOT NULL)');
          await env.DB.prepare('INSERT INTO health (value) VALUES (?)').bind('yes').run();
          const row = await env.DB.prepare('SELECT value FROM health LIMIT 1').first();
          const id = env.AUTH_RATE_LIMITER.idFromName('health');
          const coordinated = await env.AUTH_RATE_LIMITER.get(id).fetch('https://rate-limiter/ping');
          return Response.json({
            kv: await env.AUTH_KV.get('ready'),
            r2: await (await env.FILES.get('ready.txt')).text(),
            d1: row.value,
            durableObject: await coordinated.json()
          });
        }
      }
    `
	});
});

afterAll(async () => {
	await miniflare.dispose();
});

describe('Cloudflare local platform', () => {
	it('emulates KV, R2, D1, and Durable Objects through Miniflare', async () => {
		const response = await miniflare.dispatchFetch('https://starter.test/health');
		expect(await response.json()).toEqual({
			kv: 'yes',
			r2: 'yes',
			d1: 'yes',
			durableObject: { count: 1 }
		});
	});
});
