// The agents half of the JSON API (`/api/agents/**`): who the owner is, how an agents refusal
// becomes JSON, and the public shape of a listing. Clients build against docs/neon/expo-client.md.

import { resolve } from '$app/paths';
import {
	actionSummary,
	AgentsError,
	createAgents,
	hookRefusalStatus,
	isAgentId,
	statusOf,
	type Action,
	type Agents,
	type DeliveryRefusal,
	type IssuedAddress,
	type IssuedHook,
	type ListedHook,
	type Resolved
} from '$lib/modules/agents/server';
import { hookRules, legacyHookId, type AgentListing } from '$lib/modules/agents/client';
import { roleHasPermission } from '$lib/modules/auth/server';
import { json } from '@sveltejs/kit';

import { apiError, ApiRefusal, envOf, respondWith } from './json-api';
import {
	arrivalPoint,
	metersFor,
	type ArrivalRefusal,
	type MeterEnv,
	type MeterTool
} from './meters';
import { turnPlacesFor } from './turns';

export function respond(work: () => Promise<Response>): Promise<Response> {
	return respondWith(
		'agents api',
		(cause) =>
			cause instanceof AgentsError ? apiError(statusOf(cause), cause.code, cause.message) : null,
		work
	);
}

export interface Owner {
	readonly agents: Agents;
	readonly organizationId: string;
	readonly userId: string;
}

/**
 * Every agents endpoint acts for a signed-in member, on their active organisation's agents. Both
 * come from the session and never from the request.
 */
export function ownerOf(platform: App.Platform | undefined, locals: App.Locals): Owner {
	const env = envOf(platform);
	if (!locals.user) throw new ApiRefusal(401, 'unauthenticated', 'Sign in to manage agents.');
	const organizationId = locals.session?.activeOrganizationId;
	if (!organizationId) {
		throw new ApiRefusal(403, 'no_organisation', 'Choose an organisation before managing agents.');
	}
	return { agents: agentsFor(env), organizationId, userId: locals.user.id };
}

/**
 * The agents module as the API and the agent page use it. Issuing a hook resolves the places its
 * scope names within the organisation, through the places module: composition joins the two.
 */
export function agentsFor(env: Env): Agents {
	return createAgents(env, {
		places: {
			resolve: (organizationId, place) => turnPlacesFor(env).resolve(organizationId, place)
		}
	});
}

/**
 * What changing an agent takes (agents stage 5). Any member may talk to an agent and read it;
 * birthing (`create`), amending (`update`), and its hooks and addresses (`manage`) take an admin.
 */
export type AgentAction = 'create' | 'update' | 'manage';

export const adminOnly = 'Only an organisation admin can do that.';

/**
 * Whether the signed-in member may do `action` to the organisation's agents. The role is the
 * session's cached one, else one indexed membership row, and is asked only by these actions.
 */
export async function mayChangeAgents(locals: App.Locals, action: AgentAction): Promise<boolean> {
	const role = await locals.organisationRole();
	return Boolean(role && roleHasPermission(role, { agent: [action] }));
}

/** Refuses with 403 `forbidden` unless the member may do `action`. */
export async function requireAgentPermission(
	locals: App.Locals,
	action: AgentAction
): Promise<void> {
	if (!(await mayChangeAgents(locals, action))) throw new ApiRefusal(403, 'forbidden', adminOnly);
}

/**
 * What a listing looks like on the wire. The agent's id is its identity (ADR 0007) and names it in
 * every URL; organisation and user ids stay inside.
 */
export function listingView(listing: AgentListing) {
	return {
		id: listing.agentId,
		address: listing.address,
		name: listing.name,
		purpose: listing.purpose,
		bornAt: listing.bornAt
	};
}

export function unwrap<T>(result: { ok: true; value: T } | { ok: false; error: AgentsError }): T {
	if (!result.ok) throw result.error;
	return result.value;
}

/** What an issued mail address looks like on the wire, with its full address when mail is on. */
export function addressView(address: IssuedAddress, domain: string | null) {
	return {
		id: address.id,
		email: domain ? `${address.localPart}@${domain}` : null,
		localPart: address.localPart,
		givenTo: address.givenTo,
		label: address.label,
		accept: address.policy.accept,
		sender: address.policy.accept === 'sender' ? address.policy.sender : null,
		until: address.until,
		issuedAt: address.issuedAt,
		revokedAt: address.revokedAt
	};
}

/**
 * The caller's organisation's view of one agent. Reads nothing: the home checks ownership on each
 * read and answers 404 (`AgentNotFoundError`) for another organisation's agent or one never born.
 */
export function openOwned(owner: Owner, agentId: string) {
	const home = owner.agents.open(owner.organizationId, agentId);
	if (!home) throw new ApiRefusal(404, 'not_found', 'No agent with that id here.');
	return home;
}

/** An action as an approval's answer shows it: what it does, where, for whom, and how it ended. */
export function actionView(action: Action) {
	return {
		id: action.id,
		tool: action.tool,
		summary: actionSummary(action),
		destination: action.destination,
		initiator: action.initiator,
		tainted: action.tainted,
		// The reads its turn used (recall R2, decision 7); empty for an action from before R2.
		cites: action.cites,
		status: action.status,
		reason: action.reason,
		result: action.result,
		createdAt: action.createdAt,
		updatedAt: action.updatedAt
	};
}

/** What `POST /api/agents/<id>/approvals/<approvalId>` answers (docs/neon/expo-client.md). */
export function resolvedView(resolved: Resolved) {
	const { approval } = resolved;
	return {
		approval: {
			id: approval.id,
			status: approval.status,
			reason: approval.reason,
			requestedAt: approval.requestedAt,
			resolvedBy: approval.resolvedBy,
			resolvedAt: approval.resolvedAt
		},
		action: actionView(resolved.action)
	};
}

/**
 * The `security` point for an admin's decision (models.md, "Meter points"). Written only when this
 * call made the decision, so asking again counts once. Opaque ids and enums only.
 */
export function meterDecision(env: MeterEnv, agentId: string, resolved: Resolved): void {
	if (!resolved.fresh) return;
	const { action, approval } = resolved;
	metersFor(env).security({
		agentId,
		channel: 'chat',
		gate: approval.status === 'granted' ? 'approval_granted' : 'approval_revoked',
		tool: action.tool === 'unknown' ? null : (action.tool satisfies MeterTool),
		tainted: action.tainted,
		reason: approval.reason,
		actionId: action.id,
		suspectScreenings: 0
	});
}

// --- webhooks (agents stage 7) -------------------------------------------------------------------

/** Where a hook takes deliveries: its own URL, or, for the legacy hook, the pre-stage-7 one. */
export function hookUrl(origin: string, agentId: string, hookId: string): string {
	const path =
		hookId === legacyHookId
			? resolve('/hooks/agents/[agent]', { agent: agentId })
			: resolve('/hooks/agents/[agent]/[hook]', { agent: agentId, hook: hookId });
	return new URL(path, origin).href;
}

/**
 * A hook on the wire (models.md, "Wire"). Never its secret: that travels once, beside this, in the
 * answer that issued it. A hook just issued has delivered nothing yet.
 */
export function hookView(hook: IssuedHook | ListedHook, origin: string, agentId: string) {
	return {
		id: hook.id,
		url: hookUrl(origin, agentId, hook.id),
		givenTo: hook.givenTo,
		label: hook.label,
		trust: hook.trust,
		scope: hook.scope,
		dailyTurns: hook.dailyTurns,
		turnsToday: 'turnsToday' in hook ? hook.turnsToday : 0,
		scheme: hook.scheme,
		issuedAt: hook.issuedAt,
		revokedAt: hook.revokedAt,
		lastDeliveryAt: 'lastDeliveryAt' in hook ? hook.lastDeliveryAt : null
	};
}

/** Refusals that write an `arrival_refused` point; a malformed or oversized request does not. */
const meteredRefusals: readonly string[] = [
	'invalid_signature',
	'stale_signature',
	'hook_revoked',
	'hook_not_found',
	'conflict'
] satisfies readonly ArrivalRefusal[];

/**
 * A delivery to one of an agent's hooks (`/hooks/agents/<agentId>/<hookId>`, or the legacy
 * `/hooks/agents/<agentId>` with `hookId` null), as both routes answer it. The body is read as raw
 * text and handed on untouched, because the signature covers the exact bytes: no JSON parsing and no
 * schema validation before verification. One home call verifies and stores it.
 *
 * 202 with the item's id, also for a redelivery (`duplicate: true`), so a sender stops retrying.
 * Every 4xx is permanent (models.md, "Receiving a delivery"). Anything else is a 5xx, and a retry is
 * safe because a redelivery is the same item.
 */
export function deliverToHook(
	platform: App.Platform | undefined,
	request: Request,
	agentId: string,
	hookId: string | null
): Promise<Response> {
	return respond(async () => {
		const env = envOf(platform);
		// Refused before the body is read when the sender says it is too big.
		const declared = Number(request.headers.get('content-length') ?? 0);
		if (declared > hookRules.payloadBytes) {
			return apiError(
				hookRefusalStatus.too_large,
				'too_large',
				`A webhook payload is at most ${hookRules.payloadBytes / 1024} KiB. Push a reference, not the data.`
			);
		}
		const payload = await request.text();
		const result = await createAgents(env).receiveHook({
			agentId,
			hookId,
			payload,
			headers: request.headers
		});
		// Opaque ids and reason codes only: never the body, the webhook-id, or a secret. A URL that
		// can never name an agent is not worth a point.
		const meters = isAgentId(agentId) ? metersFor(env) : null;
		if (!result.ok) {
			if (meteredRefusals.includes(result.reason)) {
				meters?.security(
					arrivalPoint(agentId, 'webhook', 'arrival_refused', result.reason as ArrivalRefusal)
				);
			}
			return apiError(
				hookRefusalStatus[result.reason as DeliveryRefusal],
				result.reason,
				result.message
			);
		}
		const { arrived, capped } = result.value;
		if (capped && !arrived.duplicate)
			meters?.security(arrivalPoint(agentId, 'webhook', 'hook_cap'));
		return json(
			{
				id: arrived.item.id,
				receiptId: arrived.receipt.id,
				duplicate: arrived.duplicate,
				trust: arrived.item.trust
			},
			{ status: 202 }
		);
	});
}
