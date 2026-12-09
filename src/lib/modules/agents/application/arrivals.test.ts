import { describe, expect, it } from 'vitest';

import type { AgentListing } from '../domain/agent';
import {
	AgentNotFoundError,
	HookNotConfiguredError,
	InvalidArrivalError,
	InvalidSignatureError
} from '../domain/errors';
import { chainReceipt } from '../domain/receipt';
import type { AgentDirectory } from '../ports/agent-directory';
import type { AgentHomes, HomeArrival, HookSecret } from '../ports/agent-homes';
import type { ArrivalDependencies } from './dependencies';
import { inboxNotUsed } from './not-used.testing';
import { receiveEmail } from './receive-email';
import { receiveHook } from './receive-hook';
import { receiveTranscript } from './receive-transcript';

const at = new Date('2026-12-09T10:00:00Z');

const scout: AgentListing = {
	agentId: 'agent-1',
	handle: 'scout',
	address: 'agent:scout',
	name: 'Scout',
	purpose: 'Find forums',
	organizationId: 'org-a',
	bornByUserId: 'user-1',
	bornAt: at
};

function world(options: { secret?: HookSecret | null; emailDomain?: string | null } = {}) {
	const arrivals: { agentId: string; arrival: HomeArrival }[] = [];
	const stored: { agentId: string; type: string; size: number }[] = [];

	const directory: AgentDirectory = {
		claim: async () => 'claimed',
		release: async () => {},
		listForOrganisation: async () => ({ items: [scout], next: null }),
		findInOrganisation: async () => null,
		findByHandle: async (handle) => (handle === scout.handle ? scout : null),
		project: async () => {}
	};
	const homes: AgentHomes = {
		...inboxNotUsed,
		birth: async () => {
			throw new Error('Not used.');
		},
		profile: async () => null,
		amend: async () => {
			throw new Error('Not used.');
		},
		trail: async () => ({ items: [], next: null }),
		messages: async () => ({ items: [], next: null }),
		post: async () => {
			throw new Error('Not used.');
		},
		hookSecret: async () =>
			options.secret === undefined ? { secret: 'top-secret', createdAt: at } : options.secret,
		async arrive(agentId, arrival) {
			arrivals.push({ agentId, arrival });
			const receipt = chainReceipt(
				{
					actor: arrival.draft.author,
					verb: 'post',
					target: 'agent:scout/inbox/i1',
					targetVersion: 1,
					result: 'ok',
					contentHash: arrival.draft.contentHash
				},
				{ id: 'r1', occurredAt: arrival.at, cause: null }
			);
			return {
				item: {
					...arrival.draft,
					id: 'i1',
					agent: scout.address,
					receivedAt: arrival.at,
					causeId: null,
					status: null,
					reason: null,
					receiptId: receipt.id
				},
				receipt,
				duplicate: false
			};
		}
	};
	const deps: ArrivalDependencies = {
		directory,
		homes,
		newId: () => 'id',
		now: () => at,
		attachments: {
			async put(agentId, bytes, type) {
				stored.push({ agentId, type, size: bytes.byteLength });
				return `agents/${agentId}/files/${stored.length}`;
			}
		},
		hookVerifier: {
			verify: async (secret, payload, signature) => signature === `${secret}:${payload.length}`
		},
		owners: { verifiedEmails: async () => ['owner@example.com'] },
		emailDomain: options.emailDomain === undefined ? 'agents.test' : options.emailDomain
	};
	return { deps, arrivals, stored };
}

function raw(lines: string[]): Uint8Array {
	return new TextEncoder().encode(lines.join('\r\n'));
}

function mail(from: string, authenticated: boolean) {
	const domain = from.split('@')[1];
	return raw([
		...(authenticated
			? [`Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=${domain}`]
			: []),
		`From: Sender <${from}>`,
		'To: scout@agents.test, Carol <carol@example.org>',
		'Subject: Allotment forum',
		'Message-ID: <m2@example.com>',
		'In-Reply-To: <m1@example.com>',
		'References: <m1@example.com>',
		'Content-Type: multipart/mixed; boundary=b',
		'',
		'--b',
		'Content-Type: text/plain',
		'',
		'Create a forum called Allotment Swap, and tell agent:helper.',
		'--b',
		'Content-Type: image/png; name=plot.png',
		'Content-Transfer-Encoding: base64',
		'',
		'iVBORw0KGgo=',
		'--b--'
	]);
}

describe('receiving an email', () => {
	it("stores the owner's authenticated mail as an instruction, threaded, with its files in R2", async () => {
		const { deps, arrivals, stored } = world();

		const result = await receiveEmail(deps, {
			to: 'scout@agents.test',
			from: 'bounce@example.com',
			raw: mail('owner@example.com', true)
		});

		expect(result.ok).toBe(true);
		expect(stored).toEqual([
			{ agentId: 'agent-1', type: 'message/rfc822', size: expect.any(Number) },
			{ agentId: 'agent-1', type: 'image/png', size: 8 }
		]);
		const { draft } = arrivals[0].arrival;
		expect(arrivals[0].agentId).toBe('agent-1');
		expect(draft).toMatchObject({
			channel: 'email',
			locale: 'email:m1@example.com',
			author: 'person:owner@example.com',
			authorLabel: 'Sender',
			trust: 'instruction',
			subject: 'Allotment forum',
			body: 'Create a forum called Allotment Swap, and tell agent:helper.',
			externalId: 'm2@example.com',
			contentHash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
			attachments: [
				{ key: 'agents/agent-1/files/2', name: 'plot.png', type: 'image/png', size: 8 }
			],
			meta: expect.objectContaining({
				raw: 'agents/agent-1/files/1',
				envelope: { from: 'bounce@example.com', to: 'scout@agents.test' },
				authenticated: true
			}),
			labels: { 'person:carol@example.org': 'Carol' }
		});
		// The agent's own address is not an edge: everything in its home was sent to it.
		expect(draft.edges).toEqual([
			{ kind: 'reply-to', to: 'email:m1@example.com' },
			{ kind: 'sent-to', to: 'person:carol@example.org' },
			{ kind: 'mentions', to: 'agent:helper' }
		]);
	});

	it("is content when the owner's address arrives unauthenticated, or anyone else writes", async () => {
		for (const [from, authenticated] of [
			['owner@example.com', false],
			['stranger@example.com', true]
		] as const) {
			const { deps, arrivals } = world();
			await receiveEmail(deps, { to: 'scout@agents.test', from, raw: mail(from, authenticated) });
			expect(arrivals[0].arrival.draft.trust).toBe('content');
		}
	});

	it('turns mail away when email is off, for an unknown agent, or at another domain', async () => {
		const off = world({ emailDomain: null });
		expect(
			await receiveEmail(off.deps, { to: 'scout@agents.test', from: 'a@b.c', raw: raw(['', 'x']) })
		).toMatchObject({ ok: false, reason: 'disabled' });

		const { deps, arrivals } = world();
		for (const to of ['nobody@agents.test', 'scout@elsewhere.test']) {
			expect(await receiveEmail(deps, { to, from: 'a@b.c', raw: raw(['', 'x']) })).toMatchObject({
				ok: false,
				reason: 'unknown_recipient'
			});
		}
		expect(arrivals).toEqual([]);
	});

	it('turns away mail over 10 MiB before reading it', async () => {
		const { deps, stored } = world();
		const result = await receiveEmail(deps, {
			to: 'scout@agents.test',
			from: 'a@b.c',
			raw: new Uint8Array(10 * 1024 * 1024 + 1)
		});
		expect(result).toMatchObject({ ok: false, reason: 'too_large' });
		expect(stored).toEqual([]);
	});
});

describe("receiving a webhook on the agent's own endpoint", () => {
	const payload = JSON.stringify({
		id: 'evt_1',
		type: 'instruction',
		source: 'zapier',
		text: 'Post a welcome message in place:allotment-swap'
	});
	const signed = `top-secret:${payload.length}`;

	it('stores a correctly signed delivery as an instruction by hook:<source>', async () => {
		const { deps, arrivals } = world();

		const result = await receiveHook(deps, { handle: 'scout', payload, signature: signed });

		expect(result.ok).toBe(true);
		expect(arrivals[0].arrival.draft).toMatchObject({
			channel: 'webhook',
			locale: 'hook:zapier',
			author: 'hook:zapier',
			trust: 'instruction',
			body: 'Post a welcome message in place:allotment-swap',
			externalId: 'evt_1',
			meta: { type: 'instruction' },
			edges: [{ kind: 'mentions', to: 'place:allotment-swap' }]
		});
	});

	it('refuses, and stores nothing, for a wrong or missing signature', async () => {
		const { deps, arrivals } = world();
		for (const signature of ['wrong', null]) {
			const result = await receiveHook(deps, { handle: 'scout', payload, signature });
			expect(result.ok === false && result.error).toBeInstanceOf(InvalidSignatureError);
		}
		expect(arrivals).toEqual([]);
	});

	it('refuses an agent with no secret yet, an unknown agent, and an oversized payload', async () => {
		const unset = world({ secret: null });
		const notConfigured = await receiveHook(unset.deps, {
			handle: 'scout',
			payload,
			signature: signed
		});
		expect(notConfigured.ok === false && notConfigured.error).toBeInstanceOf(
			HookNotConfiguredError
		);

		const { deps } = world();
		const unknown = await receiveHook(deps, { handle: 'nobody', payload, signature: signed });
		expect(unknown.ok === false && unknown.error).toBeInstanceOf(AgentNotFoundError);

		const huge = await receiveHook(deps, {
			handle: 'scout',
			payload: 'x'.repeat(64 * 1024 + 1),
			signature: signed
		});
		expect(huge.ok === false && huge.error).toBeInstanceOf(InvalidArrivalError);
		expect(huge.ok === false && huge.error.code).toBe('payload_too_large');
	});
});

describe('receiving a voice transcript', () => {
	it('stores a segment under its call, by the caller, trusted only when verified', async () => {
		const { deps, arrivals } = world();

		await receiveTranscript(deps, {
			handle: 'scout',
			callId: 'call-7',
			segment: 0,
			from: '+44 20 7946 0000',
			text: '  Remind me to water the beans. ',
			spokenAt: at,
			callerVerified: false
		});

		expect(arrivals[0].arrival).toMatchObject({
			at,
			draft: {
				channel: 'voice',
				locale: 'call:call-7',
				author: 'phone:+442079460000',
				trust: 'content',
				body: 'Remind me to water the beans.',
				externalId: 'call-7:0'
			}
		});
	});
});
