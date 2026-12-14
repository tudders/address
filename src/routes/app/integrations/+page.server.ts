import { rekeyAgents } from '$lib/composition/thinking';
import {
	callbackUrl,
	createIntegrations,
	integrationManifestsFor,
	testProvidersEnabled,
	type AppSettingReader
} from '$lib/modules/integrations/server';
import { createValidator, formDataToObject } from '$lib/shared/validation';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import type { ConnectionSummary } from '$lib/modules/integrations/client';

// This route is a protocol adapter and nothing else: it reads a form, names a use case, and turns
// the result into a message. No provider knowledge, no credential handling, no vendor.
//
// The active organisation is resolved once by the app layout and stored on the session, so it is
// read from there and never from the request. An organisation id in a form body would let a caller
// name someone else's organisation (docs/architecture/database.md, rules 21 and 30).
function organisationOf(locals: App.Locals): string {
	const organizationId = locals.session?.activeOrganizationId;
	if (!organizationId) error(500, 'No active organisation for this session.');
	return organizationId;
}

/** Tells the organisation's agents a key changed. False when one could not be reached. */
async function tellAgents(
	env: Env,
	organizationId: string,
	connectionId: string,
	change: 'reconnected' | 'revoked'
): Promise<boolean> {
	try {
		await rekeyAgents(env, organizationId, connectionId, change);
		return true;
	} catch (cause) {
		console.error('integrations: could not tell agents about a key change', cause);
		return false;
	}
}

export const load: PageServerLoad = async ({ locals, parent, platform, url }) => {
	const user = locals.user;
	if (!user) redirect(303, '/login');

	// Manifests are browser-safe metadata: no provider implementation, credential, or vendor client
	// crosses this boundary. Read with the app's settings, so the E2E run's test providers are listed
	// there and nowhere else.
	const providers = integrationManifestsFor(settingsOf(platform?.env)).map((manifest) => ({
		...manifest
	}));
	// The OAuth callback cannot return an action result, so it redirects here with its outcome: a
	// `notice` when the connection was made, a `problem` when it was cancelled or refused.
	const notice = url.searchParams.get('notice');
	const problem = url.searchParams.get('problem');

	if (!platform) {
		return {
			providers,
			connections: [] as ConnectionSummary[],
			storageReady: false,
			notice,
			problem
		};
	}

	// A removed member's session has no organisation (agents stage 8). The layout gives it one, so
	// only that session waits for it; a session that carries its organisation never waits.
	const organizationId = locals.session?.activeOrganizationId ?? (await parent()).organizationId;
	if (!organizationId) error(500, 'No active organisation for this session.');
	return {
		providers,
		connections: await createIntegrations(platform.env).listConnections(organizationId),
		storageReady: true,
		notice,
		problem
	};
};

/** The app's settings, read by name, as the provider loader reads them. */
function settingsOf(env: Env | undefined): AppSettingReader {
	const settings = (env ?? {}) as unknown as Record<string, string | undefined>;
	return (key) => settings[key];
}

interface ConnectForm {
	providerId: string;
	displayName?: string;
}

const connectFormOf = (providerIds: readonly string[]) =>
	createValidator<ConnectForm>({
		type: 'object',
		properties: {
			providerId: { type: 'string', enum: [...providerIds] },
			displayName: { type: 'string' }
		},
		required: ['providerId'],
		errorMessage: 'Choose a provider to connect.'
	});

// Two forms, built once: with the test providers (only in the E2E run) and without.
const connectForms = new Map<boolean, ReturnType<typeof connectFormOf>>();

/** A provider this app can connect to here: the test providers only in the E2E run. */
function connectFormFor(env: Env) {
	const settings = settingsOf(env);
	const withTestProviders = testProvidersEnabled(settings);
	let form = connectForms.get(withTestProviders);
	if (!form) {
		form = connectFormOf(integrationManifestsFor(settings).map((manifest) => manifest.id));
		connectForms.set(withTestProviders, form);
	}
	return form;
}

const connectionForm = createValidator<{ connectionId: string }>({
	type: 'object',
	properties: { connectionId: { type: 'string', minLength: 1 } },
	required: ['connectionId'],
	errorMessage: 'Choose a connection.'
});

/**
 * Credential fields arrive as `credential.<field>` so the form can carry a provider's declared
 * fields without this route knowing their names. The use case keeps only the fields the manifest
 * declares, so anything else submitted here is dropped rather than stored.
 */
function credentialsFrom(form: Record<string, string>): Record<string, string> {
	const credentials: Record<string, string> = {};
	for (const [key, value] of Object.entries(form)) {
		if (key.startsWith('credential.')) credentials[key.slice('credential.'.length)] = value;
	}
	return credentials;
}

export const actions: Actions = {
	/**
	 * Starts an OAuth redirect connection. A POST rather than a link so a third-party page cannot
	 * make a tenant's browser begin an authorization by embedding an image.
	 */
	async authorize({ request, locals, platform, url }) {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform)
			return fail(503, { message: 'Platform bindings are unavailable.', failed: true });

		const form = formDataToObject(await request.formData());
		const parsed = connectFormFor(platform.env).parse(form);
		if (!parsed.ok) return fail(400, { message: parsed.message, failed: true });

		const result = await createIntegrations(platform.env).startAuthorization({
			organizationId: organisationOf(locals),
			userId: user.id,
			providerId: parsed.value.providerId,
			redirectUri: callbackUrl(url.origin),
			redirectPath: '/app/integrations',
			connectionId: form.connectionId || undefined
		});
		if (!result.ok) return fail(400, { message: result.error.message, failed: true });

		// Outside any try: redirect() throws, and the vendor's URL is external by design.
		redirect(303, result.value.authorizationUrl);
	},

	async connect({ request, locals, platform }) {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform)
			return fail(503, { message: 'Platform bindings are unavailable.', failed: true });

		const form = formDataToObject(await request.formData());
		const parsed = connectFormFor(platform.env).parse(form);
		if (!parsed.ok) return fail(400, { message: parsed.message, failed: true });

		const result = await createIntegrations(platform.env).connect({
			organizationId: organisationOf(locals),
			userId: user.id,
			providerId: parsed.value.providerId,
			displayName: parsed.value.displayName,
			credentials: credentialsFrom(form)
		});
		if (!result.ok) return fail(400, { message: result.error.message, failed: true });

		return { message: `Connected ${result.value.displayName}.` };
	},

	async reconnect({ request, locals, platform }) {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform)
			return fail(503, { message: 'Platform bindings are unavailable.', failed: true });

		const form = formDataToObject(await request.formData());
		const parsed = connectionForm.parse(form);
		if (!parsed.ok) return fail(400, { message: parsed.message, failed: true });

		const organizationId = organisationOf(locals);
		const result = await createIntegrations(platform.env).reconnect({
			organizationId,
			connectionId: parsed.value.connectionId,
			credentials: credentialsFrom(form)
		});
		if (!result.ok) return fail(400, { message: result.error.message, failed: true });

		// Agents thinking on this key hold it sealed; give them the new one.
		const told = await tellAgents(platform.env, organizationId, result.value.id, 'reconnected');
		if (!told) {
			return fail(502, {
				message: `Reconnected ${result.value.displayName}, but some agents still hold the old key. Reconnect again to finish.`,
				failed: true
			});
		}
		return { message: `Reconnected ${result.value.displayName}.` };
	},

	async test({ request, locals, platform }) {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform)
			return fail(503, { message: 'Platform bindings are unavailable.', failed: true });

		const parsed = connectionForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message, failed: true });

		const result = await createIntegrations(platform.env).test({
			organizationId: organisationOf(locals),
			connectionId: parsed.value.connectionId
		});
		if (!result.ok) return fail(400, { message: result.error.message, failed: true });

		return { message: `${result.value.displayName} is working.` };
	},

	async revoke({ request, locals, platform }) {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform)
			return fail(503, { message: 'Platform bindings are unavailable.', failed: true });

		const parsed = connectionForm.parse(formDataToObject(await request.formData()));
		if (!parsed.ok) return fail(400, { message: parsed.message, failed: true });

		const organizationId = organisationOf(locals);
		const result = await createIntegrations(platform.env).revoke({
			organizationId,
			connectionId: parsed.value.connectionId
		});
		if (!result.ok) return fail(400, { message: result.error.message, failed: true });

		// Agents thinking on this key hold it sealed; until each drops it, it could still be spent.
		const told = await tellAgents(platform.env, organizationId, result.value.id, 'revoked');
		if (!told) {
			return fail(502, {
				message: `Revoked ${result.value.displayName}, but some agents could not be told and may still use it. Revoke again to finish.`,
				failed: true
			});
		}
		return { message: `Revoked ${result.value.displayName}.` };
	}
};
