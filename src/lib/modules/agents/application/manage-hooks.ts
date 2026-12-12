import { AgentsError, HomeUnavailableError, InvalidHookRequestError } from '../domain/errors';
import { newHookId, newHookSecret, parseHookIssue, type IssuedHook } from '../domain/hook';
import type { Receipt } from '../domain/receipt';
import type { HookIssue } from '../ports/agent-homes';
import type { AgentsDependencies } from './dependencies';
import { keyOf } from './open-home';

// Issuing and revoking an agent's webhooks (agents stage 7). Each is given to one outside system,
// with its own secret, trust, and scope, and each is taken back on its own. Only an admin does this
// (`agent: manage`, checked where the session is); the receipts name them.

/**
 * Where an `instruction` hook may post, resolved when it is issued. A label or `place:<id>`, within
 * the organisation only; null when it has no such place. Implemented in composition, where places is.
 */
export interface HookPlaces {
	resolve(organizationId: string, place: string): Promise<string | null>;
}

export interface IssueHookInput {
	readonly organizationId: string;
	readonly userId: string;
	readonly agentId: string;
	readonly givenTo?: unknown;
	readonly label?: unknown;
	readonly trust?: unknown;
	readonly tools?: unknown;
	readonly places?: unknown;
	readonly dailyTurns?: unknown;
}

export type IssueHookResult =
	| { ok: true; value: { hook: IssuedHook; secret: string; receipt: Receipt } }
	| { ok: false; error: AgentsError };

export interface RevokeHookInput {
	readonly organizationId: string;
	readonly userId: string;
	readonly agentId: string;
	readonly hookId: string;
}

export type RevokeHookResult =
	| { ok: true; value: { hook: IssuedHook; receipt: Receipt | null } }
	| { ok: false; error: AgentsError };

function unavailable(error: unknown): { ok: false; error: AgentsError } {
	if (error instanceof AgentsError) return { ok: false, error };
	return {
		ok: false,
		error: new HomeUnavailableError(error instanceof Error ? error.message : String(error))
	};
}

/**
 * Gives out a new hook. The scope's places are resolved here, in the organisation that owns the
 * agent, so a hook can only ever name its own organisation's places. The secret is made here, held
 * by the home, and returned in this answer only.
 */
export async function issueHook(
	deps: AgentsDependencies & { readonly places: HookPlaces },
	input: IssueHookInput
): Promise<IssueHookResult> {
	let request;
	try {
		request = parseHookIssue({
			givenTo: input.givenTo,
			label: input.label,
			trust: input.trust,
			tools: input.tools,
			places: input.places,
			dailyTurns: input.dailyTurns
		});
	} catch (error) {
		if (error instanceof InvalidHookRequestError) return { ok: false, error };
		throw error;
	}
	try {
		const resolved = await Promise.all(
			request.places.map((place) => deps.places.resolve(input.organizationId, place))
		);
		const missing = request.places.find((_, index) => !resolved[index]);
		if (missing !== undefined) {
			return {
				ok: false,
				error: new InvalidHookRequestError(`No place called ${missing} in this organisation.`)
			};
		}
		const issue: HookIssue = {
			...request,
			// Two labels for one place are one place.
			places: [...new Set(resolved.map((placeId) => `place:${placeId}`))],
			id: newHookId(),
			secret: newHookSecret(),
			actor: `user:${input.userId}`,
			at: deps.now()
		};
		return { ok: true, value: await deps.homes.issueHook(keyOf(input), issue) };
	} catch (error) {
		return unavailable(error);
	}
}

/** Takes a hook back. From that moment its deliveries are refused, and its waiting actions too. */
export async function revokeHook(
	deps: AgentsDependencies,
	input: RevokeHookInput
): Promise<RevokeHookResult> {
	try {
		const value = await deps.homes.revokeHook(keyOf(input), input.hookId, {
			actor: `user:${input.userId}`,
			at: deps.now()
		});
		return { ok: true, value };
	} catch (error) {
		return unavailable(error);
	}
}
