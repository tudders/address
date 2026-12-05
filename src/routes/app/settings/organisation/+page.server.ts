// The organisation settings tab. A protocol adapter and nothing else: it reads a form, validates it,
// names a use case on a port, and turns the result into a message.
//
// Gating is by permission, checked server-side here, never by a role string and never by the absence
// of a nav link (docs/architecture/database.md, rule 27).

import {
	createMembershipDirectory,
	createMembershipReader,
	createOrganisationProfileEditor,
	createOrganisationProfileReader,
	isOrganisationRole,
	organisationNameMaxLength,
	organisationSlugMaxLength,
	readOrganisationDetails,
	roleHasPermission,
	type OrganisationMember,
	type OrganisationProfile
} from '$lib/modules/auth/server';
import { createValidator, formDataToObject } from '$lib/shared/validation';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

const inviteSchema = {
	type: 'object',
	properties: {
		email: { type: 'string', format: 'email', maxLength: 320 },
		role: { type: 'string', enum: ['admin', 'user'] }
	},
	required: ['email', 'role'],
	additionalProperties: false
};

const memberSchema = {
	type: 'object',
	properties: { memberId: { type: 'string', minLength: 1, maxLength: 128 } },
	required: ['memberId'],
	additionalProperties: false
};

const roleSchema = {
	type: 'object',
	properties: {
		memberId: { type: 'string', minLength: 1, maxLength: 128 },
		role: { type: 'string', enum: ['admin', 'user'] }
	},
	required: ['memberId', 'role'],
	additionalProperties: false
};

const invitationSchema = {
	type: 'object',
	properties: { invitationId: { type: 'string', minLength: 1, maxLength: 128 } },
	required: ['invitationId'],
	additionalProperties: false
};

// The schema bounds shape and length; `readOrganisationDetails` decides meaning. Same split as the
// login redirect, and for the same reason: a schema cannot tell a name from a row of punctuation.
const detailsSchema = {
	type: 'object',
	properties: {
		name: { type: 'string', minLength: 1, maxLength: organisationNameMaxLength },
		slug: { type: 'string', maxLength: organisationSlugMaxLength }
	},
	required: ['name'],
	additionalProperties: false
};

const validateInvite = createValidator<{ email: string; role: string }>(inviteSchema);
const validateMember = createValidator<{ memberId: string }>(memberSchema);
const validateRole = createValidator<{ memberId: string; role: string }>(roleSchema);
const validateInvitation = createValidator<{ invitationId: string }>(invitationSchema);
const validateDetails = createValidator<{ name: string; slug?: string }>(detailsSchema);

export const load: PageServerLoad = async ({ locals, platform, parent }) => {
	const user = locals.user;
	if (!user) redirect(303, '/login');
	if (!platform) error(503, 'Platform bindings are unavailable.');

	const { organizationId } = await parent();

	// Authorisation first, and on its own. `locals.organisationRole()` is one indexed row on
	// `base_auth_member` (or nothing at all, once the session carries the role) — it no longer goes
	// through Better Auth's `getActiveMemberRole` and its middleware, which is what previously made
	// this an expensive question and forced the page to derive the caller's role from a sibling
	// section's members list. That staging hack is gone: sections no longer share a fetch to prove
	// identity (ADR 0003).
	const callerRole = await locals.organisationRole();
	if (!callerRole || !roleHasPermission(callerRole, { member: ['update'] })) {
		error(403, 'You need to be an organisation admin to manage this organisation.');
	}

	// One query per section, each on an existing index, none of them repeating another's work and
	// none of them counting rows: people is `base_auth_member_organizationId_idx` joined to the user
	// row, invitations is `base_auth_invitation_organizationId_idx`, details is a primary key.
	const members = createMembershipReader(platform.env.DB);
	const profiles = createOrganisationProfileReader(platform.env.DB);
	const [people, invitations, organisation] = await Promise.all([
		organizationId ? members.listMembers(organizationId) : [],
		organizationId ? members.listPendingInvitations(organizationId) : [],
		organizationId
			? profiles.read(organizationId)
			: Promise.resolve<OrganisationProfile | null>(null)
	]);

	return {
		members: people,
		invitations,
		organisation,
		canEditDetails: roleHasPermission(callerRole, { organization: ['update'] }),
		currentUserId: user.id
	};
};

/**
 * An organisation must never be left without an admin (rule 28).
 *
 * Takes the members it judges rather than fetching them, so a caller that already holds the list
 * for its own authorisation check does not read the table a second time.
 */
function wouldRemoveLastAdmin(members: readonly OrganisationMember[], memberId: string): boolean {
	const admins = members.filter((member) => member.role === 'admin');
	return admins.length <= 1 && admins.some((member) => member.id === memberId);
}

export const actions: Actions = {
	saveDetails: async ({ locals, request }) => {
		if (!locals.user) redirect(303, '/login');

		const form = await request.formData();
		const payload = validateDetails.parse(formDataToObject(form));
		if (!payload.ok) return fail(400, { problem: payload.message });

		const callerRole = await locals.organisationRole();
		if (!callerRole || !roleHasPermission(callerRole, { organization: ['update'] })) {
			return fail(403, { problem: 'You cannot change this organisation.' });
		}

		const details = readOrganisationDetails({
			name: payload.value.name,
			slug: payload.value.slug ?? ''
		});
		if (!details.ok) return fail(400, { problem: details.problem });

		const result = await createOrganisationProfileEditor(locals.auth, request.headers).save(
			details.value
		);
		if (result.status === 'slug-taken') {
			return fail(409, { problem: 'That URL name is already in use. Choose another.' });
		}

		return { message: 'Organisation details saved.' };
	},

	invite: async ({ locals, request }) => {
		if (!locals.user) redirect(303, '/login');

		const form = await request.formData();
		const payload = validateInvite.parse(formDataToObject(form));
		if (!payload.ok) return fail(400, { problem: payload.message });

		const callerRole = await locals.organisationRole();
		if (!callerRole || !roleHasPermission(callerRole, { invitation: ['create'] })) {
			return fail(403, { problem: 'You cannot invite people to this organisation.' });
		}

		const directory = createMembershipDirectory(locals.auth, request.headers);

		const role = payload.value.role;
		if (!isOrganisationRole(role)) return fail(400, { problem: 'Unknown role.' });

		try {
			await directory.invite(payload.value.email, role);
		} catch (cause) {
			return fail(400, { problem: cause instanceof Error ? cause.message : 'Invitation failed.' });
		}

		return { message: `Invitation sent to ${payload.value.email}.` };
	},

	cancelInvitation: async ({ locals, request }) => {
		if (!locals.user) redirect(303, '/login');

		const form = await request.formData();
		const payload = validateInvitation.parse(formDataToObject(form));
		if (!payload.ok) return fail(400, { problem: payload.message });

		const callerRole = await locals.organisationRole();
		if (!callerRole || !roleHasPermission(callerRole, { invitation: ['cancel'] })) {
			return fail(403, { problem: 'You cannot cancel invitations.' });
		}

		const directory = createMembershipDirectory(locals.auth, request.headers);
		await directory.cancelInvitation(payload.value.invitationId);
		return { message: 'Invitation cancelled.' };
	},

	changeRole: async ({ locals, platform, request }) => {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform) error(503, 'Platform bindings are unavailable.');

		const form = await request.formData();
		const payload = validateRole.parse(formDataToObject(form));
		if (!payload.ok) return fail(400, { problem: payload.message });

		const organisationId = locals.session?.activeOrganizationId;
		if (!organisationId) return fail(403, { problem: 'No active organisation.' });

		const directory = createMembershipDirectory(locals.auth, request.headers);

		// Deliberately not `locals.organisationRole()`. This is a privileged mutation, and ADR 0003
		// requires those to authorise against fresh state rather than a cached session role — a
		// demoted admin must not keep changing roles for the life of their session. The members read
		// is needed anyway for the last-admin guard, so authorising from it costs nothing extra.
		const members = await createMembershipReader(platform.env.DB).listMembers(organisationId);
		const caller = members.find((member) => member.userId === user.id);
		if (!caller || !roleHasPermission(caller.role, { member: ['update'] })) {
			return fail(403, { problem: 'You cannot change roles in this organisation.' });
		}

		const role = payload.value.role;
		if (!isOrganisationRole(role)) return fail(400, { problem: 'Unknown role.' });

		if (role !== 'admin' && wouldRemoveLastAdmin(members, payload.value.memberId)) {
			return fail(400, {
				problem: 'This is the only admin. Promote someone else before changing this role.'
			});
		}

		await directory.changeRole(payload.value.memberId, role);
		return { message: 'Role updated.' };
	},

	removeMember: async ({ locals, platform, request }) => {
		const user = locals.user;
		if (!user) redirect(303, '/login');
		if (!platform) error(503, 'Platform bindings are unavailable.');

		const form = await request.formData();
		const payload = validateMember.parse(formDataToObject(form));
		if (!payload.ok) return fail(400, { problem: payload.message });

		const organisationId = locals.session?.activeOrganizationId;
		if (!organisationId) return fail(403, { problem: 'No active organisation.' });

		const directory = createMembershipDirectory(locals.auth, request.headers);

		// As above: authoritative for a privileged mutation, and the same read serves the last-admin
		// guard.
		const members = await createMembershipReader(platform.env.DB).listMembers(organisationId);
		const caller = members.find((member) => member.userId === user.id);
		if (!caller || !roleHasPermission(caller.role, { member: ['delete'] })) {
			return fail(403, { problem: 'You cannot remove people from this organisation.' });
		}

		if (wouldRemoveLastAdmin(members, payload.value.memberId)) {
			return fail(400, {
				problem: 'This is the only admin. Promote someone else before removing them.'
			});
		}

		await directory.removeMember(payload.value.memberId);
		return { message: 'Member removed.' };
	}
};
