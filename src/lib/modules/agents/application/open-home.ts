import type { AgentListing, AgentProfile } from '../domain/agent';
import type { Receipt } from '../domain/receipt';
import type { AgentsDependencies } from './dependencies';

export interface OpenedHome {
	readonly listing: AgentListing;
	readonly profile: Promise<AgentProfile | null>;
	readonly trail: Promise<readonly Receipt[]>;
}

/**
 * Finds an agent through the directory, scoped to the caller's organisation, and opens its home.
 * Null means "not found" whether the agent does not exist or belongs to someone else: the answer to
 * an outsider must not reveal which. The home's profile and trail are returned unawaited so each
 * section of the page can resolve on its own.
 */
export async function openHome(
	deps: AgentsDependencies,
	input: { organizationId: string; handle: string; trailLimit?: number }
): Promise<OpenedHome | null> {
	const listing = await deps.directory.findInOrganisation(input.organizationId, input.handle);
	if (!listing) return null;

	return {
		listing,
		profile: deps.homes.profile(listing.agentId),
		trail: deps.homes.trail(listing.agentId, input.trailLimit ?? 50)
	};
}
