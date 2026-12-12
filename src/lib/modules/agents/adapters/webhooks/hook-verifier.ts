import { verifySignedPayload, WebhookVerificationError } from '$lib/modules/webhooks/server';

// Unused since agents stage 7: a delivery is verified inside the agent's home
// (`adapters/cloudflare/hook-signature.ts`), and the `HookVerifier` port is gone. Kept only until its
// deletion is approved; nothing new may import it.
export const hookVerifier: {
	verify(secret: string, payload: string, signature: string): Promise<boolean>;
} = {
	async verify(secret, payload, signature) {
		try {
			await verifySignedPayload(secret, payload, signature);
			return true;
		} catch (error) {
			if (error instanceof WebhookVerificationError) return false;
			throw error;
		}
	}
};
