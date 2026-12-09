// The settings surface, as a list rather than as markup.
//
// Deliberately not in `src/lib/config/product.ts`. That file contains product navigation, while
// Settings names administration that every copy of this starter needs. Product-identity planning
// must not accidentally remove organisation or billing management.

export interface SettingsSection {
	readonly label: string;
	readonly href: `/app/settings/${string}`;
	readonly description: string;
}

export const settingsSections = [
	{
		label: 'Organisation',
		href: '/app/settings/organisation',
		description: 'Name, members, roles, and invitations.'
	},
	{
		label: 'Billing',
		href: '/app/settings/billing',
		description: 'Plans, purchases, and credits.'
	},
	{
		label: 'Thinking',
		href: '/app/settings/thinking',
		description: "Every agent's thinking budget and what it cost, with each agent's models."
	}
] as const satisfies readonly SettingsSection[];

/** Where `/app/settings` sends someone who arrived without choosing a section. */
export const defaultSettingsSection = settingsSections[0].href;
