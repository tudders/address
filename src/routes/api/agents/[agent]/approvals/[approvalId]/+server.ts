import {
	meterDecision,
	ownerOf,
	requireAgentPermission,
	resolvedView,
	respond,
	unwrap
} from '$lib/composition/agents-api';
import { envOf, readBody } from '$lib/composition/json-api';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// An admin grants or revokes one waiting action (agents stage 6, plan decision 2). The home writes a
// `grant` or `revoke` receipt; a grant queues the action, which then runs through the turns consumer
// with the same action id. Deciding the same way again answers the same; the other way is 409.

const decisionBody = createValidator<{ decision: 'grant' | 'revoke' }>({
	type: 'object',
	properties: { decision: { type: 'string', enum: ['grant', 'revoke'] } },
	required: ['decision'],
	// Anything else is refused, never ignored: the approver comes from the session only.
	additionalProperties: false,
	errorMessage: 'Send { "decision": "grant" } or { "decision": "revoke" }, nothing else.'
});

export const POST: RequestHandler = ({ params, request, locals, platform }) =>
	respond(async () => {
		const owner = ownerOf(platform, locals);
		// An admin (`agent: manage`) decides. A member sees the approval but is refused here.
		await requireAgentPermission(locals, 'manage');
		const { decision } = await readBody(request, decisionBody);
		const resolved = unwrap(
			await owner.agents.decideApproval({
				organizationId: owner.organizationId,
				userId: owner.userId,
				agentId: params.agent,
				approvalId: params.approvalId,
				decision
			})
		);
		meterDecision(envOf(platform), params.agent, resolved);
		return json(resolvedView(resolved));
	});
