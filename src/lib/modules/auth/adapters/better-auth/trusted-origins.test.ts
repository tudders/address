import { describe, expect, it } from 'vitest';
import { trustedOriginsFor } from './trusted-origins';

const env = (vars: Partial<Env>) => vars as Env;

describe('trustedOriginsFor', () => {
	it('trusts the request origin, the base URL and the native app scheme by default', () => {
		expect(
			trustedOriginsFor(env({ APP_ENV: 'production' }), 'https://a.test', 'https://b.test')
		).toEqual(['https://a.test', 'https://b.test', 'address://']);
	});

	it('uses TRUSTED_ORIGINS when set, and still trusts the native app scheme', () => {
		expect(
			trustedOriginsFor(
				env({ APP_ENV: 'production', TRUSTED_ORIGINS: ' https://x.test , ,https://y.test' }),
				'https://a.test',
				'https://a.test'
			)
		).toEqual(['https://x.test', 'https://y.test', 'address://']);
	});

	it('does not list the native app scheme twice', () => {
		expect(
			trustedOriginsFor(
				env({ APP_ENV: 'production', TRUSTED_ORIGINS: 'https://x.test,address://' }),
				'https://a.test',
				'https://a.test'
			)
		).toEqual(['https://x.test', 'address://']);
	});

	// `exp://` would prefix-match any Expo Go host, including an attacker's, so it is never implied.
	it.each(['development', 'test', 'production'])(
		'never trusts bare Expo Go (exp://) in %s',
		(APP_ENV) => {
			const origins = trustedOriginsFor(env({ APP_ENV }), 'http://l.test', 'http://l.test');
			expect(origins.some((value) => value.startsWith('exp://'))).toBe(false);
		}
	);

	it('trusts an exact Expo Go dev address only when configured', () => {
		expect(
			trustedOriginsFor(
				env({ APP_ENV: 'development', TRUSTED_ORIGINS: 'http://l.test,exp://192.168.1.20:8081' }),
				'http://l.test',
				'http://l.test'
			)
		).toEqual(['http://l.test', 'exp://192.168.1.20:8081', 'address://']);
	});
});
