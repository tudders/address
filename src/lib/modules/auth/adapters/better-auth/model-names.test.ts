import { describe, expect, it } from 'vitest';

import { authModelNames, runtimeCoreModelConfig } from './model-names';

describe('Better Auth runtime model names', () => {
	it('keeps every core model mapped to its generated Drizzle table', () => {
		expect(runtimeCoreModelConfig).toMatchObject({
			user: { modelName: authModelNames.user },
			session: {
				modelName: authModelNames.session,
				cookieCache: { enabled: true, maxAge: 60 }
			},
			account: { modelName: authModelNames.account },
			verification: {
				modelName: authModelNames.verification,
				storeInDatabase: true
			}
		});
	});
});
