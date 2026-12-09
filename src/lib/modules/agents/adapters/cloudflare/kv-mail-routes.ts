import type { MailRoute, MailRoutes } from '../../ports/mail-routes';

// Mail routes in Workers KV: one key per issued local part, written once and read at the edge on
// every inbound message (ADR 0006: no agent read path touches D1). KV can take up to a minute to show
// a new key everywhere, so an address may bounce for that minute after it is issued; nothing else
// depends on KV being current, because acceptance is decided in the agent's home.

const key = (localPart: string) => `mail:${localPart.toLowerCase()}`;

export function createKvMailRoutes(kv: KVNamespace): MailRoutes {
	return {
		async put(localPart, route) {
			await kv.put(key(localPart), JSON.stringify(route));
		},
		async find(localPart) {
			return kv.get<MailRoute>(key(localPart), 'json');
		}
	};
}
