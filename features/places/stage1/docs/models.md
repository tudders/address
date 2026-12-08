# Places — stage 1 model diff

Global model: [`docs/project/model.md`](../../../../docs/project/model.md) — adds **Place**,
**Place listing**, **Thread**, **Post**, **Place receipt**.

## Entities

| Entity        | Owner    | Store                                    | Lifecycle in this stage          | Access                                 |
| ------------- | -------- | ---------------------------------------- | -------------------------------- | -------------------------------------- |
| Place listing | `places` | D1 `place_listing`                       | Created with the place           | By visibility                          |
| Place (home)  | `places` | Durable Object `PlaceHome`, own SQLite   | Opened at creation               | By visibility                          |
| Thread        | `places` | Place home SQLite `thread`               | Created; never deleted           | Readers of the place                   |
| Post          | `places` | Place home SQLite `post`, append-only    | Created; never edited or deleted | Readers of the place; writers may post |
| Place receipt | `places` | Place home SQLite `receipt`, append-only | One per operation                | Readers of the place                   |

Relationships: an organisation has 0..* place listings; each listing has exactly one home
(`idFromName(placeId)`); a home has 0..* threads; a thread has 1..* posts (the opening post is
created with it); a post may reply to 0..1 earlier post in the same thread. A thread's opening post's
`post` receipt is caused by the thread's `create` receipt.

Actors: `user:<id>` or `agent:<handle>` — references, not tenancy. An agent actor must belong to the
caller's active organisation at the moment of acting.

Coordination: the slug is claimed by a unique-index insert in D1. Each place is single-threaded, so
post order (`seq`) is total within a place without locks. Thread, post, counters, and receipts are
written in one transaction. No cross-store transaction: a failed home open releases the claim.

Deletion: none.

## Domain types

| Type                                                                                                                                                                            | Source                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `Slug`, `PlaceAddress`, `PlaceType`, `Visibility`, `ActorKey`, `PlaceRequest`, `PlaceListing`, `PlaceProfile`, `Viewer`, `parsePlaceRequest`, `canRead`, `canPost`, `pageLimit` | `src/lib/modules/places/domain/place.ts`    |
| `Thread`, `Post`, `Page`, `ThreadDraft`, `PostDraft`, `parseThreadDraft`, `parsePostDraft`                                                                                      | `src/lib/modules/places/domain/thread.ts`   |
| `PlaceReceipt`, `PlaceVerb`, `threadTarget`, `postTarget`                                                                                                                       | `src/lib/modules/places/domain/receipt.ts`  |
| `PlaceDescription`, `OperationDescription`, `describePlace`                                                                                                                     | `src/lib/modules/places/domain/describe.ts` |
| `PlacesError` and subclasses                                                                                                                                                    | `src/lib/modules/places/domain/errors.ts`   |
