export { createAuth, type Auth } from './adapters/better-auth/create-auth';
export { roleHasPermission } from './adapters/better-auth/access-control';
export { createMembershipDirectory } from './adapters/better-auth/membership-directory';
export { createMembershipReader } from './adapters/d1/membership-reader';
export { createMemberAddresses } from './adapters/kv/member-addresses';
export type { MemberAddresses } from './ports/member-addresses';
export type { MembershipEvents } from './ports/membership-events';
export {
	createCallerRoleResolver,
	type CallerRoleLookup,
	type CallerRoleResolver
} from './application/caller-role';
export {
	ensureActiveOrganisation,
	type OrganisationBootstrap
} from './adapters/better-auth/organisation-bootstrap';
export { createPendingInvitationLookup } from './adapters/d1/pending-invitation-lookup';
export type { PendingInvitationLookup } from './ports/pending-invitation-lookup';
export { createOrganisationProfileReader } from './adapters/d1/organisation-profile';
export { createOrganisationProfileEditor } from './adapters/better-auth/organisation-profile';
export type {
	OrganisationDetailsSaved,
	OrganisationProfile,
	OrganisationProfileEditor,
	OrganisationProfileReader
} from './ports/organisation-profile';
export {
	organisationNameMaxLength,
	organisationSlugMaxLength,
	readOrganisationDetails,
	toOrganisationSlug,
	type OrganisationDetails
} from './domain/organisation-details';
export type {
	MembershipDirectory,
	MembershipReader,
	OrganisationInvitation,
	OrganisationMember
} from './ports/membership-directory';
export {
	defaultInviteRole,
	describeRole,
	isOrganisationRole,
	organisationRoles,
	type OrganisationRole
} from './domain/role';
