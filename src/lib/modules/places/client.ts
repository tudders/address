// The only browser-safe entry point for places: pure domain values and UI.

export {
	canPost,
	canRead,
	isPlaceId,
	isSlug,
	labelFrom,
	pageLimit,
	placeAddressOf,
	placeRefOf,
	placeRules,
	visibilities,
	type ActorKey,
	type PlaceAddress,
	type PlaceListing,
	type PlaceProfile,
	type PlaceRef,
	type PlaceType,
	type Slug,
	type Viewer,
	type Visibility
} from './domain/place';
export type { Page, Post, Thread } from './domain/thread';
export type { PlaceReceipt } from './domain/receipt';
export type { PlaceDescription } from './domain/describe';

export { default as PlaceDirectory } from './ui/place-directory.svelte';
export { default as PlaceView } from './ui/place-view.svelte';
export { default as ThreadView } from './ui/thread-view.svelte';
