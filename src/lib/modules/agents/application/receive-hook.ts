import {
	AgentNotFoundError,
	AgentsError,
	HookNotConfiguredError,
	InvalidArrivalError,
	InvalidSignatureError
} from '../domain/errors';
import { hookRules, readHookDelivery } from '../domain/hook';
import { mentionsIn, trustOf } from '../domain/item';
import type { Arrived } from '../ports/agent-homes';
import { contentHashOf } from './content-hash';
import type { ArrivalDependencies } from './dependencies';

export interface ReceiveHookInput {
	/** The agent the webhook URL names, by id. */
	readonly agentId: string;
	/** The exact bytes received. The signature covers them, so they are never parsed first. */
	readonly payload: string;
	readonly signature: string | null;
}

export type ReceiveHookResult = { ok: true; value: Arrived } | { ok: false; error: AgentsError };

/**
 * A delivery to the agent's own webhook. Verify first, read second, store third (the `webhooks`
 * module's receive pattern): the signature is checked against the secret the agent's home holds, and
 * only then is the payload read. A valid signature makes the item an instruction, by `hook:<source>`.
 * A redelivery (same delivery id, or same bytes) is the same item.
 */
export async function receiveHook(
	deps: ArrivalDependencies,
	input: ReceiveHookInput
): Promise<ReceiveHookResult> {
	try {
		// Cheap refusals first: nothing is hashed or verified for a payload that can never be stored.
		if (input.payload.length > hookRules.payloadBytes) {
			throw new InvalidArrivalError(
				`A webhook payload is at most ${hookRules.payloadBytes / 1024} KiB. Push a reference, not the data.`,
				true
			);
		}
		const listing = await deps.directory.findById(input.agentId);
		if (!listing) throw new AgentNotFoundError();
		const hook = await deps.homes.hookSecret(listing.agentId);
		if (!hook) throw new HookNotConfiguredError();
		if (!input.signature) {
			throw new InvalidSignatureError(`send it in the ${hookRules.signatureHeader} header`);
		}
		if (!(await deps.hookVerifier.verify(hook.secret, input.payload, input.signature))) {
			throw new InvalidSignatureError('it does not match the payload under the current secret');
		}

		const delivery = readHookDelivery(input.payload);
		const value = await deps.homes.arrive(listing.agentId, {
			at: deps.now(),
			draft: {
				channel: 'webhook',
				locale: delivery.author,
				author: delivery.author,
				trust: trustOf({ kind: 'hook', signatureValid: true }),
				subject: delivery.subject,
				body: delivery.body,
				contentHash: await contentHashOf(input.payload),
				externalId: delivery.externalId,
				attachments: [],
				meta: delivery.meta,
				edges: mentionsIn(`${delivery.subject ?? ''}\n${delivery.body}`).map((to) => ({
					kind: 'mentions',
					to
				}))
			}
		});
		return { ok: true, value };
	} catch (error) {
		if (error instanceof AgentsError) return { ok: false, error };
		throw error;
	}
}
