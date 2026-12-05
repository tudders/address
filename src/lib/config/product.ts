import type { ProductIdentity } from './product-identity';

export const product = {
	name: 'Starter Culture',
	slug: 'starter-culture',
	tagline: 'A thoughtful starting point for the product you actually want to build.',
	purpose: 'Turn a proven Cloudflare application shape into your next focused product.',
	audience: 'Small teams who care about product quality, operational clarity, and momentum.',
	primaryAction: 'Start shaping the product',
	// `soon` marks a route that is still a placeholder, so the shell can say so. Clear it when the
	// route grows a real feature -- Integrations is the worked example that already has.
	//
	// This is the *product's* navigation: the sections a team names for themselves. Administering the
	// organisation and its billing are not among them -- every copy of this starter has both -- so
	// they live under Settings and are listed in the workspace module. Change this configuration only
	// when an accepted navigation decision is implemented in its owning vertical slice.
	nav: [
		{ label: 'Workspace', href: '/app', soon: false },
		{ label: 'Projects', href: '/app/projects', soon: true },
		{ label: 'Integrations', href: '/app/integrations', soon: false },
		{ label: 'Webhooks', href: '/app/webhooks', soon: false },
		{ label: 'Diagnostics', href: '/app/diagnostics', soon: false },
		{ label: 'Settings', href: '/app/settings', soon: false }
	]
} as const satisfies ProductIdentity;

export type Product = typeof product;
