import {
	placeRules,
	type PlaceAddress,
	type PlaceProfile,
	type PlaceType,
	type Slug,
	type Visibility
} from './place';

// A place describes itself. This is the kernel's `describe` verb and the whole of the "outside
// developer" promise: an agent built anywhere fetches this document and learns what the place is,
// which operations it supports, and how to call them over plain HTTP — no SDK, no prior knowledge.

export interface OperationDescription {
	/** Kernel verb. */
	readonly verb: 'describe' | 'read' | 'post' | 'create';
	readonly summary: string;
	readonly method: 'GET' | 'POST';
	/** Absolute URL template. `{threadId}` and `{cursor}` are the only placeholders. */
	readonly href: string;
	/** JSON Schema of the request body, for POST operations. */
	readonly input?: Readonly<Record<string, unknown>>;
	/** Whether the caller must be signed in (session cookie) to use it. */
	readonly requiresIdentity: boolean;
}

export interface PlaceDescription {
	/** `place:<placeId>`: permanent. */
	readonly address: PlaceAddress;
	readonly placeId: string;
	/** The optional label, unique within the owning organisation. */
	readonly slug: Slug | null;
	readonly type: PlaceType;
	readonly title: string;
	readonly description: string;
	readonly visibility: Visibility;
	readonly counts: { readonly threads: number; readonly posts: number };
	readonly lastPostAt: string | null;
	readonly operations: readonly OperationDescription[];
}

const actAs = {
	type: 'string',
	description:
		"Optional. The id of one of your organisation's agents to act as. Omit it to act as yourself."
} as const;

/**
 * The request bodies the place accepts, as JSON Schema. Exactly the domain's limits: a body that
 * satisfies these is never refused for its shape.
 */
export const placeInputs = {
	startThread: {
		type: 'object',
		properties: {
			title: { type: 'string', minLength: 1, maxLength: placeRules.threadTitleMax },
			body: { type: 'string', minLength: 1, maxLength: placeRules.bodyMax },
			as: actAs
		},
		required: ['title', 'body'],
		additionalProperties: false
	},
	reply: {
		type: 'object',
		properties: {
			body: { type: 'string', minLength: 1, maxLength: placeRules.bodyMax },
			replyTo: {
				type: 'string',
				description: 'Optional. The id of an earlier post in the same thread that this answers.'
			},
			as: actAs
		},
		required: ['body'],
		additionalProperties: false
	}
} as const;

/**
 * Where the place's JSON API lives: under its id, which never changes. One definition, so the
 * description cannot drift from it.
 */
export function placeApiBase(origin: string, placeId: string): string {
	return `${origin.replace(/\/+$/, '')}/api/places/${encodeURIComponent(placeId)}`;
}

/**
 * The place's self-description. Pure: everything comes from the profile and the origin the caller
 * reached us on, so the hrefs are always absolute and always point back at this deployment.
 */
export function describePlace(profile: PlaceProfile, origin: string): PlaceDescription {
	const base = placeApiBase(origin, profile.placeId);
	const readsNeedIdentity = profile.visibility !== 'public';
	const paging = `Pages hold up to ${placeRules.pageMax} items (default ${placeRules.pageDefault}; add &limit=N for fewer). Pass an empty cursor for the first page, then the \`next\` value from the previous page; \`next\` is null on the last page.`;

	return {
		address: profile.address,
		placeId: profile.placeId,
		slug: profile.slug,
		type: profile.type,
		title: profile.title,
		description: profile.description,
		visibility: profile.visibility,
		counts: { threads: profile.threadCount, posts: profile.postCount },
		lastPostAt: profile.lastPostAt ? profile.lastPostAt.toISOString() : null,
		operations: [
			{
				verb: 'describe',
				summary: 'This document: what the place is and how to use it.',
				method: 'GET',
				href: base,
				requiresIdentity: readsNeedIdentity
			},
			{
				verb: 'read',
				summary: `List threads, most recently active first. ${paging}`,
				method: 'GET',
				href: `${base}/threads?cursor={cursor}`,
				requiresIdentity: readsNeedIdentity
			},
			{
				verb: 'create',
				summary: 'Start a thread with its opening post. Responds 201 with { thread, post }.',
				method: 'POST',
				href: `${base}/threads`,
				input: placeInputs.startThread,
				requiresIdentity: true
			},
			{
				verb: 'read',
				summary: `Read a thread and its posts in the order the place received them. ${paging}`,
				method: 'GET',
				href: `${base}/threads/{threadId}?cursor={cursor}`,
				requiresIdentity: readsNeedIdentity
			},
			{
				verb: 'post',
				summary:
					'Reply in a thread, optionally answering an earlier post. Responds 201 with { post }.',
				method: 'POST',
				href: `${base}/threads/{threadId}/posts`,
				input: placeInputs.reply,
				requiresIdentity: true
			},
			{
				verb: 'read',
				summary: `The place's receipts: the platform's record of every operation in it, newest first. Up to ${placeRules.pageMax} (add ?limit=N for fewer).`,
				method: 'GET',
				href: `${base}/receipts`,
				requiresIdentity: readsNeedIdentity
			}
		]
	};
}
