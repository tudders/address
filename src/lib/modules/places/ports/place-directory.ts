import type { PlaceListing, Slug } from '../domain/place';
import type { Page } from '../domain/thread';

/**
 * The directory of places. Durable Objects cannot be enumerated, so this index is how anything
 * finds a place without waking it. It holds no threads or posts: those live in the place's home.
 * Writes here happen once per place (at creation), never per post — the directory is not on the
 * hot path.
 */
export interface PlaceDirectory {
	/** The insert is the uniqueness check. 'taken' means nothing was written. */
	claim(listing: PlaceListing): Promise<'claimed' | 'taken'>;
	/** Undoes a claim whose home never opened. */
	release(placeId: string): Promise<void>;
	/** Global lookup. Access is decided by the caller with `canRead`. */
	findBySlug(slug: Slug): Promise<PlaceListing | null>;
	/** Every place the organisation owns, newest first. */
	listForOrganisation(organizationId: string): Promise<readonly PlaceListing[]>;
	/** Public places, newest first, keyset-paginated. */
	listPublic(cursor: string | null, limit: number): Promise<Page<PlaceListing>>;
}
