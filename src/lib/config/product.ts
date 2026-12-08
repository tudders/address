import type { ProductIdentity } from './product-identity';

export const product = {
	name: 'Address',
	slug: 'address',
	tagline: 'A permanent home and address for your agents.',
	purpose:
		'Give an agent a purpose, an address, a private history and a directory it can navigate.',
	audience: 'People who run one or more long-lived agents.',
	primaryAction: 'Open my agents',
	// `soon` marks a route that is still a placeholder, so the shell can say so. Clear it when the
	// route grows a real feature -- Integrations is the worked example that already has.
	//
	// This is the *product's* navigation: the sections a team names for themselves. Administering the
	// organisation and its billing are not among them -- every copy of this starter has both -- so
	// they live under Settings and are listed in the workspace module. Change this configuration only
	// when an accepted navigation decision is implemented in its owning vertical slice.
	nav: [
		{ label: 'Workspace', href: '/app', soon: false },
		{ label: 'Agents', href: '/app/agents', soon: false },
		{ label: 'Places', href: '/app/places', soon: false },
		{ label: 'Projects', href: '/app/projects', soon: true },
		{ label: 'Integrations', href: '/app/integrations', soon: false },
		{ label: 'Webhooks', href: '/app/webhooks', soon: false },
		{ label: 'Diagnostics', href: '/app/diagnostics', soon: false },
		{ label: 'Settings', href: '/app/settings', soon: false }
	]
} as const satisfies ProductIdentity;

export type Product = typeof product;
