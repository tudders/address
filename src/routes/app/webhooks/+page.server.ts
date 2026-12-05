import { createWebhooks } from '$lib/modules/webhooks/server';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, platform }) => {
	if (!locals.user) redirect(303, '/login');
	if (!platform) return { deliveries: [], bindingsAvailable: false };

	return {
		deliveries: await createWebhooks(platform.env).listDeliveries(),
		bindingsAvailable: true
	};
};
