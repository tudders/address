import type { Jurisdiction } from '../domain/agent';

/** Where mail to one issued local part goes: the agent, and which of its addresses it is. */
export interface MailRoute {
	readonly agentId: string;
	readonly addressId: string;
	/** The agent home's jurisdiction, recorded so mail can reach the home without a lookup. */
	readonly jurisdiction?: Jurisdiction;
}

/**
 * How inbound mail finds its agent without touching the directory (ADR 0006, ADR 0007). Written once
 * when an address is issued and never changed, so a cache that lags is harmless. Routing is all it
 * does: whether the mail is accepted (revoked, expired, wrong sender) is the agent's home's decision,
 * so a revocation takes effect at once even while a route still exists.
 */
export interface MailRoutes {
	put(localPart: string, route: MailRoute): Promise<void>;
	/** Null when no address with that local part was ever issued. */
	find(localPart: string): Promise<MailRoute | null>;
}
