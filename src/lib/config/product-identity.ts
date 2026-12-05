export interface ProductNavigationItem {
	readonly label: string;
	readonly href: `/app${string}`;
	readonly soon: boolean;
}

export interface ProductIdentity {
	readonly name: string;
	readonly slug: string;
	readonly tagline: string;
	readonly purpose: string;
	readonly audience: string;
	readonly primaryAction: string;
	readonly nav: readonly ProductNavigationItem[];
}
