import type { PlaceDirectory } from '../ports/place-directory';
import type { PlaceHomes } from '../ports/place-homes';

export interface PlacesDependencies {
	readonly directory: PlaceDirectory;
	readonly homes: PlaceHomes;
	readonly newId: () => string;
	readonly now: () => Date;
}
