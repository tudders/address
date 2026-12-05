import { describe, expect, it, vi } from 'vitest';
import { createCloudflareOtpEmailSender } from './otp-email-sender';

const message = {
	email: 'person@example.com',
	otp: '123456',
	type: 'sign-in' as const
};

describe('createCloudflareOtpEmailSender', () => {
	it('sends an OTP through the Cloudflare Email Service binding', async () => {
		const send = vi.fn().mockResolvedValue({ messageId: 'email-id' });
		const sender = createCloudflareOtpEmailSender({
			binding: { send } as unknown as SendEmail,
			from: 'auth@example.com',
			fromName: 'Starter Culture'
		});

		await sender.send(message);

		expect(send).toHaveBeenCalledOnce();
		expect(send).toHaveBeenCalledWith({
			from: 'Starter Culture <auth@example.com>',
			to: 'person@example.com',
			subject: 'Your sign-in code',
			text: 'Your one-time sign-in code is 123456. It expires in five minutes.'
		});
	});

	it('reports a rejected Cloudflare request', async () => {
		const error = Object.assign(new Error('Sender domain is not verified'), {
			code: 'E_SENDER_NOT_VERIFIED'
		});
		const sender = createCloudflareOtpEmailSender({
			binding: { send: vi.fn().mockRejectedValue(error) } as unknown as SendEmail,
			from: 'auth@example.com',
			fromName: 'Starter Culture'
		});

		await expect(sender.send(message)).rejects.toThrow(
			'Cloudflare Email Service rejected the OTP email (E_SENDER_NOT_VERIFIED): Sender domain is not verified'
		);
	});
});
