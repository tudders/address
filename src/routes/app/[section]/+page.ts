import { product } from '$lib/config/product';
import { error } from '@sveltejs/kit';
import type { PageLoad } from './$types';

export const load: PageLoad = ({ params }) => {
	const item = product.nav.find((entry) => entry.href === `/app/${params.section}`);
	if (!item) error(404, 'This placeholder page is not configured.');
	return { title: item.label };
};
