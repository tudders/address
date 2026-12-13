import { createDiagnostics } from '$lib/modules/diagnostics/server';
import { storageProbeLimits } from '$lib/modules/diagnostics/client';
import { createIntegrations } from '$lib/modules/integrations/server';
import { didRefresh, tokenStateOf } from '$lib/modules/integrations/client';
import { createValidator, formDataToObject } from '$lib/shared/validation';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import type { AvailableOperation, ConnectionSummary } from '$lib/modules/integrations/client';
import type { DatabaseTable } from '$lib/modules/diagnostics/client';

// The active organisation is resolved once by the app layout and stored on the session, so it is
// read from there and never from the request. An organisation id in a form body would let a caller
// name someone else's organisation (docs/architecture/database.md, rules 21 and 30).
function organisationOf(locals: App.Locals): string {
	const organizationId = locals.session?.activeOrganizationId;
	if (!organizationId) error(500, 'No active organisation for this session.');
	return organizationId;
}

export const load: PageServerLoad = async ({ locals, parent, platform }) => {
	if (!locals.user) redirect(303, '/login');
	if (!platform) {
		return {
			inventory: { d1: [], r2: [], kv: [] },
			tables: [] as DatabaseTable[],
			connections: [] as ConnectionSummary[],
			operations: [] as AvailableOperation[],
			bindingsAvailable: false
		};
	}

	const diagnostics = createDiagnostics(platform.env);
	const integrations = createIntegrations(platform.env);
	// A removed member's session has no organisation (agents stage 8). The layout gives it one, so
	// only that session waits for it; a session that carries its organisation never waits.
	const organizationId = locals.session?.activeOrganizationId ?? (await parent()).organizationId;
	if (!organizationId) error(500, 'No active organisation for this session.');

	const [inventory, tables, connections, operations] = await Promise.all([
		diagnostics.listInventory(locals.user.id),
		diagnostics.listTables(),
		integrations.listConnections(organizationId),
		integrations.listAvailableOperations({ organizationId })
	]);

	return { inventory, tables, connections, operations, bindingsAvailable: true };
};

interface CreateProbeForm {
	label: string;
	payload: string;
}

const createProbeForm = createValidator<CreateProbeForm>({
	type: 'object',
	properties: {
		label: { type: 'string', minLength: 1, maxLength: storageProbeLimits.label },
		payload: { type: 'string', minLength: 1, maxLength: storageProbeLimits.payload }
	},
	required: ['label', 'payload'],
	additionalProperties: false,
	errorMessage: 'Provide a label and payload within the displayed limits.'
});

const probeIdForm = createValidator<{ id: string }>({
	type: 'object',
	properties: { id: { type: 'string', minLength: 1, maxLength: 64 } },
	required: ['id'],
	additionalProperties: false,
	errorMessage: 'Choose a valid storage probe.'
});

const executeForm = createValidator<{ connectionId: string; operationId: string; input?: string }>({
	type: 'object',
	properties: {
		connectionId: { type: 'string', minLength: 1, maxLength: 64 },
		operationId: { type: 'string', minLength: 1, maxLength: 128 },
		input: { type: 'string', maxLength: 10_000 }
	},
	required: ['connectionId', 'operationId'],
	additionalProperties: false,
	errorMessage: 'Choose a connection and an operation to run.'
});

// Additional properties are tolerated here, unlike the probe forms: "Mark token due" is a second
// submit button on the run form, so it posts the operation and input fields too, and they are
// simply not this action's business.
const connectionForm = createValidator<{ connectionId: string }>({
	type: 'object',
	properties: { connectionId: { type: 'string', minLength: 1, maxLength: 64 } },
	required: ['connectionId'],
	errorMessage: 'Choose a connection.'
});

function context(locals: App.Locals, platform: App.Platform | undefined) {
	if (!locals.user) redirect(303, '/login');
	if (!platform) return null;
	return { user: locals.user, diagnostics: createDiagnostics(platform.env) };
}

export const actions: Actions = {
	async create({ request, locals, platform }) {
		const current = context(locals, platform);
		if (!current) return fail(503, { message: 'Cloudflare platform bindings are unavailable.' });
		const parsed = createProbeForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message });

		try {
			await current.diagnostics.createProbe({
				ownerId: current.user.id,
				label: parsed.value.label,
				payload: parsed.value.payload
			});
			return { success: 'D1 metadata, R2 payload, and KV marker were created successfully.' };
		} catch (cause) {
			console.error('storage probe creation failed', cause);
			return fail(500, {
				message: cause instanceof Error ? cause.message : 'Could not create the storage probe.'
			});
		}
	},

	async inspect({ request, locals, platform }) {
		const current = context(locals, platform);
		if (!current) return fail(503, { message: 'Cloudflare platform bindings are unavailable.' });
		const parsed = probeIdForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message });

		try {
			const inspected = await current.diagnostics.inspectProbe(current.user.id, parsed.value.id);
			if (!inspected) return fail(404, { message: 'That D1 probe no longer exists.' });
			const missing = [
				inspected.r2Value === null ? 'R2 object' : null,
				inspected.kvValue === null ? 'KV value' : null
			].filter(Boolean);
			return {
				success:
					missing.length === 0 ? 'D1, R2, and KV contents were fetched successfully.' : undefined,
				message:
					missing.length > 0
						? `D1 succeeded, but the ${missing.join(' and ')} is missing.`
						: undefined,
				inspected
			};
		} catch (cause) {
			console.error('storage probe inspection failed', cause);
			return fail(500, {
				message: cause instanceof Error ? cause.message : 'Could not fetch the storage probe.'
			});
		}
	},

	async delete({ request, locals, platform }) {
		const current = context(locals, platform);
		if (!current) return fail(503, { message: 'Cloudflare platform bindings are unavailable.' });
		const parsed = probeIdForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message });

		try {
			const deleted = await current.diagnostics.deleteProbe(current.user.id, parsed.value.id);
			if (!deleted) return fail(404, { message: 'That probe no longer exists.' });
			return { success: 'R2 payload, KV marker, and D1 metadata were deleted successfully.' };
		} catch (cause) {
			console.error('storage probe deletion failed', cause);
			return fail(500, {
				message: cause instanceof Error ? cause.message : 'Could not delete the storage probe.'
			});
		}
	},

	/**
	 * Runs one operation through a stored connection and reports what the executor did, including
	 * whether it renewed the access token on the way. The result is a report, never a rethrow: an
	 * `IntegrationResult` failure is a successful diagnosis, so it is rendered rather than failed.
	 */
	async execute({ request, locals, platform }) {
		if (!locals.user) redirect(303, '/login');
		if (!platform)
			return fail(503, { runnerMessage: 'Cloudflare platform bindings are unavailable.' });

		const parsed = executeForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { runnerMessage: parsed.message });

		const raw = parsed.value.input?.trim() ?? '';
		let input: unknown;
		try {
			input = raw === '' ? {} : JSON.parse(raw);
		} catch {
			return fail(400, { runnerMessage: 'Input is not valid JSON.' });
		}

		const integrations = createIntegrations(platform.env);
		const organizationId = organisationOf(locals);
		const find = async (id: string): Promise<ConnectionSummary | undefined> =>
			(await integrations.listConnections(organizationId)).find(
				(connection) => connection.id === id
			);

		const before = await find(parsed.value.connectionId);
		if (!before) return fail(404, { runnerMessage: 'That connection no longer exists.' });

		const startedAt = Date.now();
		const result = await integrations.execute({
			organizationId,
			connectionId: parsed.value.connectionId,
			operationId: parsed.value.operationId,
			input
		});
		const durationMs = Date.now() - startedAt;

		// Read the connection again rather than trusting the executor to report a refresh: the token
		// schedule either side of the call is the evidence, and it comes from the same store the
		// executor wrote to.
		const after = (await find(parsed.value.connectionId)) ?? before;

		return {
			report: {
				connectionId: parsed.value.connectionId,
				operationId: parsed.value.operationId,
				input: raw,
				durationMs,
				output: result.ok ? result.value : undefined,
				error: result.ok ? undefined : result.error,
				before: tokenStateOf(before),
				after: tokenStateOf(after),
				refreshed: didRefresh(tokenStateOf(before), tokenStateOf(after))
			}
		};
	},

	/** Brings the next token refresh forward to now, so the following run has to renew it. */
	async markRefreshDue({ request, locals, platform }) {
		if (!locals.user) redirect(303, '/login');
		if (!platform)
			return fail(503, { runnerMessage: 'Cloudflare platform bindings are unavailable.' });

		const parsed = connectionForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { runnerMessage: parsed.message });

		const result = await createIntegrations(platform.env).markRefreshDue({
			organizationId: organisationOf(locals),
			connectionId: parsed.value.connectionId
		});
		if (!result.ok) return fail(400, { runnerMessage: result.error.message });

		return {
			runnerSuccess: `${result.value.displayName} will renew its access token on the next run.`
		};
	}
};
