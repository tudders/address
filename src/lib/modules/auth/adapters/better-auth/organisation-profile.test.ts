import { describe, expect, it, vi } from 'vitest';
import { createOrganisationProfileEditor } from './organisation-profile';
import type { Auth } from './create-auth';

const details = { name: 'Acme Widgets', slug: 'acme-widgets' };

function editorFor(updateOrganization: ReturnType<typeof vi.fn>) {
	const auth = { api: { updateOrganization } } as unknown as Auth;
	return createOrganisationProfileEditor(auth, new Headers());
}

describe('createOrganisationProfileEditor', () => {
	it('sends the details and reports a save', async () => {
		const updateOrganization = vi.fn().mockResolvedValue({ id: 'org-1', ...details });

		expect(await editorFor(updateOrganization).save(details)).toEqual({ status: 'saved' });
		expect(updateOrganization).toHaveBeenCalledWith({
			headers: expect.any(Headers),
			body: { data: details }
		});
	});

	it('never names the organisation in the request', async () => {
		// The endpoint falls back to the session's active organisation when the body omits the id.
		// Sending one would let a caller rename an organisation they only know the id of.
		const updateOrganization = vi.fn().mockResolvedValue({});
		await editorFor(updateOrganization).save(details);

		const body = updateOrganization.mock.calls[0][0].body;
		expect(body).not.toHaveProperty('organizationId');
	});

	it('reports a taken slug as an outcome rather than an error', async () => {
		const updateOrganization = vi
			.fn()
			.mockRejectedValue(new Error('Organization slug already taken'));

		expect(await editorFor(updateOrganization).save(details)).toEqual({ status: 'slug-taken' });
	});

	it('lets any other failure through', async () => {
		// The alternative is the mistake that put an invited user in their own organisation: a catch
		// that turns "the write did not happen" into a success the caller then reports as one.
		const updateOrganization = vi.fn().mockRejectedValue(new Error('D1_ERROR: no such table'));

		await expect(editorFor(updateOrganization).save(details)).rejects.toThrow('D1_ERROR');
	});
});
