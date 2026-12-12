import type { PlaceListing, Slug } from '../domain/place';
import type { Page } from '../domain/thread';

/**
 * The directory of places. Durable Objects cannot be enumerated, so this index is how anything
 * finds a place without waking it. It holds no threads or posts: those live in the place's home.
 * Writes here happen once per place (at creation), never per post — the directory is not on the
 * hot path.
 */
export interface PlaceDirectory {
	/**
	 * The insert is the uniqueness check. `taken`: the label names another place in the
	 * organisation. `exists`: this place id is already listed (a retried creation). Neither writes.
	 */
	claim(listing: PlaceListing): Promise<'claimed' | 'exists' | 'taken'>;
	/** Undoes a claim whose home never opened. */
	release(placeId: string): Promise<void>;
	/** Access is decided by the caller with `canRead`. */
	findById(placeId: string): Promise<PlaceListing | null>;
	/**
	 * The organisation's place with that label, else the oldest public place with it. Signed out
	 * (`organizationId` null), only a public place. Access is still decided by the caller.
	 */
	findBySlug(slug: Slug, organizationId: string | null): Promise<PlaceListing | null>;
	/** Every place the organisation owns, newest first. */
	listForOrganisation(organizationId: string): Promise<readonly PlaceListing[]>;
	/** Public places, newest first, keyset-paginated. */
	listPublic(cursor: string | null, limit: number): Promise<Page<PlaceListing>>;
}
