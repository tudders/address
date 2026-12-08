import type { Page } from '$lib/shared/keyset-cursor';
import { pageLimit, type AgentListing, type AgentProfile } from '../domain/agent';
import type { Receipt } from '../domain/receipt';
import type { AgentsDependencies } from './dependencies';

export interface OpenedHome {
	readonly listing: AgentListing;
	/** Each read is a call to the home, made only when asked for, so a caller pays for what it uses. */
	profile(): Promise<AgentProfile | null>;
	trail(cursor?: string | null, limit?: number): Promise<Page<Receipt>>;
}

/**
 * Finds an agent through the directory, scoped to the caller's organisation. Null means "not found"
 * whether the agent does not exist or belongs to someone else: the answer to an outsider must not
 * reveal which. Opening wakes nothing. The home is called only by the reads the caller makes.
 */
export async function openHome(
	deps: AgentsDependencies,
	input: { organizationId: string; handle: string }
): Promise<OpenedHome | null> {
	const listing = await deps.directory.findInOrganisation(input.organizationId, input.handle);
	if (!listing) return null;

	return {
		listing,
		profile: () => deps.homes.profile(listing.agentId),
		trail: (cursor = null, limit) => deps.homes.trail(listing.agentId, cursor, pageLimit(limit))
	};
}
