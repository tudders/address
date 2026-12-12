// The one way anything reaches a Durable Object (review 2026-12-09, finding 9).
//
// An object's jurisdiction is fixed when it is created: the same name in another jurisdiction is a
// different object, and an object never moves. So every stub is derived here, from its name and its
// jurisdiction, and nowhere else calls `idFromName`. Null is no jurisdiction, which is every object
// today; the day one is born in the EU, only the callers that learn its jurisdiction change.

/** Where an object's data lives. Null: no jurisdiction. */
export type ObjectJurisdiction = 'eu' | 'fedramp' | null;

export function durableObject<T extends Rpc.DurableObjectBranded | undefined>(
	namespace: DurableObjectNamespace<T>,
	name: string,
	jurisdiction: ObjectJurisdiction = null
): DurableObjectStub<T> {
	const scoped = jurisdiction ? namespace.jurisdiction(jurisdiction) : namespace;
	return scoped.get(scoped.idFromName(name));
}
