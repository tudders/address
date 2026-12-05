import { DurableObject } from 'cloudflare:workers';

export type RateLimitValue = { key: string; count: number; lastRequest: number };

export class AuthRateLimiter extends DurableObject<Env> {
	async get(): Promise<RateLimitValue | null> {
		return (await this.ctx.storage.get<RateLimitValue>('rate-limit')) ?? null;
	}

	async set(value: RateLimitValue): Promise<void> {
		await this.ctx.storage.put('rate-limit', value);
	}

	async consume(
		key: string,
		rule: { window: number; max: number }
	): Promise<{ allowed: boolean; retryAfter: number | null }> {
		return this.ctx.storage.transaction(async (storage) => {
			const now = Date.now();
			const windowMs = rule.window * 1000;
			const current = await storage.get<RateLimitValue>('rate-limit');

			if (!current || now - current.lastRequest >= windowMs) {
				await storage.put('rate-limit', { key, count: 1, lastRequest: now });
				return { allowed: true, retryAfter: null };
			}

			if (current.count >= rule.max) {
				const retryAfter = Math.max(1, Math.ceil((windowMs - (now - current.lastRequest)) / 1000));
				return { allowed: false, retryAfter };
			}

			await storage.put('rate-limit', { ...current, count: current.count + 1 });
			return { allowed: true, retryAfter: null };
		});
	}
}
