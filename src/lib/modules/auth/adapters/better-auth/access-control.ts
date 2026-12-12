// The permission model: statements in one place, roles as subsets of them.
//
// Application code never tests `role === 'admin'`. It asks whether the member holds a permission, so
// the whole model stays readable in this file instead of drifting across the codebase
// (docs/architecture/database.md, rule 23).
//
// The vendor import is legal here and nowhere else: this is an adapter.

import { createAccessControl } from 'better-auth/plugins/access';
import type { OrganisationRole } from '../../domain/role';

// The permission vocabulary. Adding a role later is cheap; discovering a resource was never in this
// list means retrofitting every check that should have gated it.
//
// `organization`, `member` and `invitation` are the plugin's own built-in statements -- its member
// and invitation endpoints check them, so the admin role below must keep covering them or the plugin
// starts refusing its own administrator.
export const statement = {
	organization: ['update', 'delete'],
	member: ['create', 'update', 'delete'],
	invitation: ['create', 'cancel'],
	connection: ['create', 'read', 'update', 'revoke'],
	billing: ['read', 'manage'],
	// Agents stage 5. Any member may talk to an agent and read it; only an admin may birth one
	// (it spends the organisation's cap), change it, or manage its secret and addresses.
	agent: ['create', 'update', 'manage']
} as const;

export const accessControl = createAccessControl(statement);

export const adminRole = accessControl.newRole({
	organization: ['update', 'delete'],
	member: ['create', 'update', 'delete'],
	invitation: ['create', 'cancel'],
	connection: ['create', 'read', 'update', 'revoke'],
	billing: ['read', 'manage'],
	agent: ['create', 'update', 'manage']
});

export const userRole = accessControl.newRole({
	connection: ['read'],
	billing: ['read']
});

export const roles = { admin: adminRole, user: userRole };

/**
 * Whether a role holds every action listed for each resource.
 *
 * Synchronous and in-memory. The role definitions above are the entire permission model, so a
 * caller that already knows a member's role can authorise them without touching the database.
 * Better Auth's `hasPermission` endpoint answers the same question over the network, paying a
 * member lookup and a user lookup to re-derive a role the caller usually already holds — which is
 * most of what `docs/diag/fetch people.png` caught.
 *
 * This does not replace server-side gating; it relocates it. Every caller still resolves the role
 * from the session on the server (rule 27) and still checks a permission rather than a role name.
 */
export function roleHasPermission(
	role: OrganisationRole,
	permissions: Record<string, readonly string[]>
): boolean {
	const definition = roles[role];
	return definition.authorize(permissions as Parameters<typeof definition.authorize>[0]).success;
}
