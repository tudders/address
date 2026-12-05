// `/app/settings` is a heading, not a page. It sends people to the first real section rather than
// showing an index of two links they can already see in the settings nav beside them.
//
// A load-level redirect, so the client router follows it without throwing the document away.

import { defaultSettingsSection } from '$lib/modules/workspace/server';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = () => {
	redirect(307, defaultSettingsSection);
};
