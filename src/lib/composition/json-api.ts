// The protocol half every JSON API route shares (`/api/places/**`, `/api/agents/**`): how a request
// body or query is read, and how a refusal becomes JSON. The contract is documented for clients in
// docs/neon/expo-client.md ("Contract rules the app can rely on").
//
// Every failure is `{ error: { code, message } }`, so a client can branch on `code` without parsing
// prose.

import { json } from '@sveltejs/kit';

import type { Validator } from '$lib/shared/validation';

/** A refusal decided at the protocol boundary, before or around the use case. */
export class ApiRefusal extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string
	) {
		super(message);
	}
}

export function apiError(status: number, code: string, message: string): Response {
	return json({ error: { code, message } }, { status });
}

/**
 * Runs a handler and turns every refusal it throws into the JSON error shape. `translate` maps a
 * module's own errors to a response and returns null for anything it doesn't recognise.
 */
export async function respondWith(
	label: string,
	translate: (cause: unknown) => Response | null,
	work: () => Promise<Response>
): Promise<Response> {
	try {
		return await work();
	} catch (cause) {
		if (cause instanceof ApiRefusal) return apiError(cause.status, cause.code, cause.message);
		const translated = translate(cause);
		if (translated) return translated;
		console.error(`${label} failed`, cause);
		return apiError(500, 'internal', 'Something went wrong. Try again.');
	}
}

export function envOf(platform: App.Platform | undefined): Env {
	if (!platform)
		throw new ApiRefusal(503, 'platform_unavailable', 'Platform bindings are unavailable.');
	return platform.env;
}

/**
 * Reads and validates a JSON body. Requiring `application/json` is also the CSRF line for these
 * endpoints: a cross-site page can only send it after a CORS preflight this app never grants, and
 * SvelteKit's origin check already refuses cross-site form-encoded POSTs.
 */
export async function readBody<T>(request: Request, validator: Validator<T>): Promise<T> {
	const type = request.headers.get('content-type') ?? '';
	if (!/^application\/json\b/i.test(type)) {
		throw new ApiRefusal(415, 'unsupported_media_type', 'Send the body as application/json.');
	}

	let payload: unknown;
	try {
		payload = await request.json();
	} catch {
		throw new ApiRefusal(400, 'invalid_request', 'The body is not valid JSON.');
	}

	const parsed = validator.parse(payload);
	if (!parsed.ok) throw new ApiRefusal(400, 'invalid_request', parsed.message);
	return parsed.value;
}

/** Reads and validates the query string as a flat object of strings. */
export function readQuery<T>(url: URL, validator: Validator<T>): T {
	const parsed = validator.parse(Object.fromEntries(url.searchParams));
	if (!parsed.ok) throw new ApiRefusal(400, 'invalid_request', parsed.message);
	return parsed.value;
}

/** Query string fields every paged read accepts. Empty `cursor` means the first page. */
export interface PageQuery {
	cursor?: string;
	limit?: string;
}

export const pageQuerySchema = {
	type: 'object',
	properties: {
		cursor: { type: 'string', maxLength: 1024 },
		limit: { type: 'string', pattern: '^[0-9]{1,6}$' }
	},
	errorMessage: '`cursor` is the `next` value of a previous page, and `limit` a whole number.'
} as const;

export function pageOf(query: PageQuery): { cursor: string | null; limit: number | undefined } {
	return {
		cursor: query.cursor || null,
		limit: query.limit ? Number(query.limit) : undefined
	};
}
