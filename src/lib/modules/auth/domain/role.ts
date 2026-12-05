// The organisation role vocabulary, in the product's own words and free of any vendor type.
//
// A role answers "what can this person do inside this organisation". It is held on the membership,
// not on the user, because the same person can be an admin of one organisation and a plain user of
// another. See docs/architecture/database.md#access-control-roles-and-permissions.
//
// The platform axis -- "is this person an operator of the deployment" -- is deliberately absent. It
// is an extension point, and if it is ever added it must not reuse these two words.

export const organisationRoles = ['admin', 'user'] as const;

export type OrganisationRole = (typeof organisationRoles)[number];

/** The role a member gets when they create an organisation. Must be a role that can manage members. */
export const creatorRole: OrganisationRole = 'admin';

/** The role an invitation defaults to when the inviter does not choose one. */
export const defaultInviteRole: OrganisationRole = 'user';

export function isOrganisationRole(value: unknown): value is OrganisationRole {
	return typeof value === 'string' && organisationRoles.includes(value as OrganisationRole);
}

export function describeRole(role: OrganisationRole): string {
	return role === 'admin'
		? 'Manages members, invitations, integrations, and billing'
		: 'Uses the product and reads its own data';
}
