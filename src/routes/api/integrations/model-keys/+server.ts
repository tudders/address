import {
	keyHolderOf,
	modelKeysOf,
	modelKeyView,
	refusalOf,
	requireConnectionPermission,
	respond
} from '$lib/composition/model-keys-api';
import { ApiRefusal, readBody, readQuery } from '$lib/composition/json-api';
import { requiredCredentialFields } from '$lib/modules/integrations/client';
import { createValidator } from '$lib/shared/validation';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// The organisation's model keys (Q12.1): the connections its agents can think on. Any member may list
// them; an admin connects one. No answer ever carries a credential.

const noQuery = createValidator<Record<string, never>>({
	type: 'object',
	properties: {},
	additionalProperties: false,
	errorMessage: 'This list takes no query.'
});

// Revoked keys are kept as history by integrations; they can't be used or brought back from here, so
// the list leaves them out. A handful per organisation: one page, no cursor.
export const GET: RequestHandler = ({ url, locals, platform }) =>
	respond(async () => {
		const holder = keyHolderOf(platform, locals);
		readQuery(url, noQuery);
		await requireConnectionPermission(locals, 'read');
		const keys = await modelKeysOf(holder);
		return json({
			items: keys.filter((key) => key.status !== 'revoked').map((key) => modelKeyView(key, holder))
		});
	});

interface ConnectBody {
	provider: string;
	label?: string;
	credentials: Record<string, string>;
}

// Shape only. Which providers exist and which fields each declares are checked below, against the
// catalogue, so an unknown credential field is refused rather than silently dropped.
const connectBody = createValidator<ConnectBody>({
	type: 'object',
	properties: {
		provider: { type: 'string', minLength: 1, maxLength: 64 },
		label: { type: 'string', maxLength: 100 },
		credentials: {
			type: 'object',
			additionalProperties: { type: 'string', maxLength: 4096 }
		}
	},
	required: ['provider', 'credentials'],
	additionalProperties: false,
	errorMessage:
		'Send provider (an id from /api/integrations/model-providers), credentials ({ <field>: "<value>" }), and optionally label.'
});

export const POST: RequestHandler = ({ request, locals, platform }) =>
	respond(async () => {
		const holder = keyHolderOf(platform, locals);
		const body = await readBody(request, connectBody);
		await requireConnectionPermission(locals, 'create');

		const provider = holder.providers.get(body.provider);
		if (!provider) {
			throw new ApiRefusal(
				400,
				'invalid_key',
				`"${body.provider}" is not a model provider that can be connected with a key here.`
			);
		}
		const fields = new Set(requiredCredentialFields(provider.auth));
		const unknown = Object.keys(body.credentials).filter((field) => !fields.has(field));
		if (unknown.length > 0) {
			throw new ApiRefusal(
				400,
				'invalid_request',
				`${provider.displayName} takes only ${[...fields].join(', ')}; not ${unknown.join(', ')}.`
			);
		}

		// Verified with the provider before anything is stored.
		const connected = await holder.integrations.connect({
			organizationId: holder.organizationId,
			userId: holder.userId,
			providerId: provider.id,
			displayName: body.label,
			credentials: body.credentials
		});
		if (!connected.ok) throw refusalOf(connected.error);
		return json({ key: modelKeyView(connected.value, holder) }, { status: 201 });
	});
