import { describe, expect, it } from 'vitest';

import {
	AgentNotFoundError,
	HookNotConfiguredError,
	InvalidArrivalError,
	InvalidSignatureError
} from '../domain/errors';
import { chainReceipt } from '../domain/receipt';
import type { IssuedAddress } from '../domain/mail-address';
import type { AgentHomes, Arrived, HomeArrival, HookSecret } from '../ports/agent-homes';
import type { ArrivalDependencies } from './dependencies';
import { directoryNotRead, inboxNotUsed, testIds } from './not-used.testing';
import { receiveEmail } from './receive-email';
import { receiveHook } from './receive-hook';
import { receiveTranscript } from './receive-transcript';

const at = new Date('2026-12-09T10:00:00Z');

const scout = { agentId: 'agent-1', address: 'agent:agent-1', organizationId: 'org-a' } as const;

/** The address scout gave out and that the tests mail: `scout@agents.test`. */
function issued(overrides: Partial<IssuedAddress> = {}): IssuedAddress {
	return {
		id: 'addr-1',
		localPart: 'scout',
		givenTo: 'user:user-1',
		label: 'Owner',
		policy: { accept: 'anyone' },
		until: null,
		issuedAt: at,
		revokedAt: null,
		...overrides
	};
}

function world(
	options: {
		secret?: HookSecret | null;
		emailDomain?: string | null;
		address?: Partial<IssuedAddress>;
		/** What the home already stored from this author under this id, for a redelivery. */
		earlier?: (author: string, externalId: string) => Omit<Arrived, 'duplicate'> | null;
	} = {}
) {
	const arrivals: { agentId: string; arrival: HomeArrival }[] = [];
	const stored: { agentId: string; type: string; size: number }[] = [];
	/** Each organisation the owners' addresses were asked for. */
	const ownerLookups: string[] = [];
	// A real home answers not found for an agent that was never born; here, anyone but scout.
	const born = (agentId: string) => {
		if (agentId !== scout.agentId) throw new AgentNotFoundError();
	};
	const homes: AgentHomes = {
		...inboxNotUsed,
		birth: async () => {
			throw new Error('Not used.');
		},
		profile: async () => {
			throw new Error('Not used.');
		},
		amend: async () => {
			throw new Error('Not used.');
		},
		trail: async () => ({ items: [], next: null }),
		messages: async () => ({ items: [], next: null }),
		post: async () => {
			throw new Error('Not used.');
		},
		async signingSecret(agentId) {
			born(agentId);
			return options.secret === undefined
				? { secret: 'top-secret', createdAt: at }
				: options.secret;
		},
		admission: async (agentId, addressId, seen) =>
			agentId === scout.agentId && addressId === 'addr-1'
				? {
						address: issued(options.address),
						organizationId: scout.organizationId,
						earlier:
							seen && options.earlier?.(seen.author, seen.externalId)
								? { ...options.earlier(seen.author, seen.externalId)!, duplicate: true }
								: null
					}
				: null,
		async arrive(agentId, arrival) {
			born(agentId);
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
		// No arrival reads the directory (stage 4): the home answers for itself.
		directory: directoryNotRead,
		homes,
		routes: {
			put: async () => {},
			find: async (localPart) =>
				localPart === 'scout' ? { agentId: scout.agentId, addressId: 'addr-1' } : null
		},
		...testIds(),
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
		owners: {
			async isOwnerAddress(organizationId, email) {
				ownerLookups.push(organizationId);
				return organizationId === scout.organizationId && email === 'owner@example.com';
			}
		},
		emailDomain: options.emailDomain === undefined ? 'agents.test' : options.emailDomain
	};
	return { deps, arrivals, stored, ownerLookups };
}

function raw(lines: string[]): Uint8Array {
	return new TextEncoder().encode(lines.join('\r\n'));
}

function mail(
	from: string,
	authenticated: boolean,
	options: { servId?: string; fromLines?: string[] } = {}
) {
	const domain = from.split('@')[1];
	return raw([
		...(authenticated
			? [
					`Authentication-Results: ${options.servId ?? 'mx.cloudflare.net'}; dmarc=pass header.from=${domain}`
				]
			: []),
		...(options.fromLines ?? [`From: Sender <${from}>`]),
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
		'Create a forum called Allotment Swap, and tell agent:01m9dg51rbfpnpkgmptc3wxkxv.',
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
			body: 'Create a forum called Allotment Swap, and tell agent:01m9dg51rbfpnpkgmptc3wxkxv.',
			externalId: 'm2@example.com',
			contentHash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
			attachments: [
				{ key: 'agents/agent-1/files/2', name: 'plot.png', type: 'image/png', size: 8 }
			],
			meta: expect.objectContaining({
				raw: 'agents/agent-1/files/1',
				envelope: { from: 'bounce@example.com', to: 'scout@agents.test' },
				via: { addressId: 'addr-1', givenTo: 'user:user-1' },
				authenticated: true
			}),
			labels: { 'person:carol@example.org': 'Carol' }
		});
		// The agent's own address is not an edge: everything in its home was sent to it.
		expect(draft.edges).toEqual([
			{ kind: 'via', to: 'agent:agent-1/address/addr-1' },
			{ kind: 'reply-to', to: 'email:m1@example.com' },
			{ kind: 'sent-to', to: 'person:carol@example.org' },
			{ kind: 'mentions', to: 'agent:01m9dg51rbfpnpkgmptc3wxkxv' }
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

	it("asks for the home owner's addresses only when the sender's domain passed DMARC", async () => {
		const unauthenticated = world();
		await receiveEmail(unauthenticated.deps, {
			to: 'scout@agents.test',
			from: 'owner@example.com',
			raw: mail('owner@example.com', false)
		});
		expect(unauthenticated.ownerLookups).toEqual([]);

		const authenticated = world();
		await receiveEmail(authenticated.deps, {
			to: 'scout@agents.test',
			from: 'owner@example.com',
			raw: mail('owner@example.com', true)
		});
		// The organisation comes from the agent's home, not from a directory read.
		expect(authenticated.ownerLookups).toEqual(['org-a']);
		expect(authenticated.arrivals[0].arrival.draft.trust).toBe('instruction');
	});

	it('turns mail away at an address the agent has taken back, or that has expired', async () => {
		for (const [address, reason] of [
			[{ revokedAt: new Date('2026-12-09T09:00:00Z') }, 'revoked'],
			[{ until: new Date('2026-12-09T09:00:00Z') }, 'expired']
		] as const) {
			const { deps, arrivals } = world({ address });
			const result = await receiveEmail(deps, {
				to: 'scout@agents.test',
				from: 'a@example.com',
				raw: mail('a@example.com', true)
			});
			expect(result).toMatchObject({ ok: false, reason });
			expect(arrivals).toHaveLength(0);
		}
	});

	it('takes mail at a one-sender address only from that sender', async () => {
		const { deps, arrivals } = world({
			address: { policy: { accept: 'sender', sender: 'news@example.com' } }
		});
		expect(
			await receiveEmail(deps, {
				to: 'scout@agents.test',
				from: 'x@example.com',
				raw: mail('other@example.com', true)
			})
		).toMatchObject({ ok: false, reason: 'sender' });
		expect(
			await receiveEmail(deps, {
				to: 'scout@agents.test',
				from: 'x@example.com',
				raw: mail('news@example.com', true)
			})
		).toMatchObject({ ok: true });
		expect(arrivals).toHaveLength(1);
	});

	it('takes a one-sender address only from mail Cloudflare vouched for, with one sender', async () => {
		const { deps, arrivals } = world({
			address: { policy: { accept: 'sender', sender: 'news@example.com' } }
		});
		for (const raw of [
			mail('news@example.com', false),
			mail('news@example.com', true, { servId: 'forged.example' }),
			mail('news@example.com', true, {
				fromLines: ['From: news@example.com', 'From: attacker@evil.test']
			}),
			mail('news@example.com', true, { fromLines: ['From: news@example.com, attacker@evil.test'] })
		]) {
			expect(
				await receiveEmail(deps, { to: 'scout@agents.test', from: 'x@example.com', raw })
			).toMatchObject({
				ok: false,
				reason: 'sender',
				message: 'This address does not take mail from you.'
			});
		}
		expect(arrivals).toEqual([]);
	});

	it("is content, not the owner's instruction, when it names two senders", async () => {
		const { deps, arrivals } = world();
		await receiveEmail(deps, {
			to: 'scout@agents.test',
			from: 'owner@example.com',
			raw: mail('owner@example.com', true, {
				fromLines: ['From: owner@example.com', 'From: attacker@evil.test']
			})
		});
		expect(arrivals[0].arrival.draft.trust).toBe('content');
	});

	it('returns a redelivered message as the first arrival, storing nothing and reading no body', async () => {
		const first = await receiveEmail(world().deps, {
			to: 'scout@agents.test',
			from: 'a@example.com',
			raw: mail('a@example.com', true)
		});
		if (!first.ok) throw new Error('The first delivery should arrive.');

		const { deps, arrivals, stored, ownerLookups } = world({
			earlier: (author, externalId) =>
				author === 'person:a@example.com' && externalId === 'm2@example.com' ? first.value : null
		});
		const again = await receiveEmail(deps, {
			to: 'scout@agents.test',
			from: 'a@example.com',
			raw: mail('a@example.com', true)
		});
		expect(again).toMatchObject({ ok: true, value: { duplicate: true } });
		expect(arrivals).toEqual([]);
		expect(stored).toEqual([]);
		expect(ownerLookups).toEqual([]);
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

		const result = await receiveHook(deps, { agentId: 'agent-1', payload, signature: signed });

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
			const result = await receiveHook(deps, { agentId: 'agent-1', payload, signature });
			expect(result.ok === false && result.error).toBeInstanceOf(InvalidSignatureError);
		}
		expect(arrivals).toEqual([]);
	});

	it('refuses an agent with no secret yet, an unknown agent, and an oversized payload', async () => {
		const unset = world({ secret: null });
		const notConfigured = await receiveHook(unset.deps, {
			agentId: 'agent-1',
			payload,
			signature: signed
		});
		expect(notConfigured.ok === false && notConfigured.error).toBeInstanceOf(
			HookNotConfiguredError
		);

		const { deps } = world();
		const unknown = await receiveHook(deps, { agentId: 'nobody', payload, signature: signed });
		expect(unknown.ok === false && unknown.error).toBeInstanceOf(AgentNotFoundError);

		const huge = await receiveHook(deps, {
			agentId: 'agent-1',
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
			agentId: 'agent-1',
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

describe('receiving a voice transcript for an agent that was never born', () => {
	it('is not found, from the home, and nothing is stored', async () => {
		const { deps, arrivals } = world();
		await expect(
			receiveTranscript(deps, {
				agentId: 'nobody',
				callId: 'call-7',
				segment: 0,
				from: '+44 20 7946 0000',
				text: 'Hello',
				spokenAt: at,
				callerVerified: true
			})
		).rejects.toBeInstanceOf(AgentNotFoundError);
		expect(arrivals).toEqual([]);
	});
});
