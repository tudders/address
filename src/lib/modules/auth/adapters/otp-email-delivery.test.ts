import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOtpEmailDelivery, createOtpEmailSender } from './otp-email-delivery';

const message = {
	email: 'person@example.com',
	otp: '123456',
	type: 'sign-in' as const
};

function env(overrides: Partial<Env> = {}): Env {
	const send = vi.fn().mockResolvedValue({ messageId: 'email-id' });
	return {
		APP_ENV: 'test',
		EMAIL: { send } as unknown as SendEmail,
		MAIL_FROM: 'auth@example.com',
		...overrides
	} as Env;
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('createOtpEmailSender', () => {
	it('delivers through the configured provider', async () => {
		const testEnv = env();

		await createOtpEmailSender(testEnv).send(message);

		expect(testEnv.EMAIL.send).toHaveBeenCalledOnce();
	});

	it('logs the OTP locally when no provider is configured', async () => {
		const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
		await createOtpEmailSender(env({ EMAIL: undefined, MAIL_FROM: undefined })).send(message);

		expect(info).toHaveBeenCalledWith('[auth:local] sign-in OTP for person@example.com: 123456');
	});

	it('fails closed when production mail configuration is incomplete', async () => {
		await expect(
			createOtpEmailSender(env({ APP_ENV: 'production', EMAIL: undefined })).send(message)
		).rejects.toThrow('The EMAIL binding and MAIL_FROM are required in production.');
	});

	it('reports delivery failures to the auth request', async () => {
		const error = Object.assign(new Error('Rate limit exceeded'), {
			code: 'E_RATE_LIMIT_EXCEEDED'
		});
		const testEnv = env({
			EMAIL: { send: vi.fn().mockRejectedValue(error) } as unknown as SendEmail
		});

		await expect(createOtpEmailDelivery(testEnv)(message)).rejects.toThrow(
			'Cloudflare Email Service rejected the OTP email (E_RATE_LIMIT_EXCEEDED): Rate limit exceeded'
		);
	});
});
