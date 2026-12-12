import {
	isSenderAuthenticated,
	localPartAt,
	parseEmail,
	parseEmailHead,
	threadRootOf,
	type EmailAddress
} from '../domain/email';
import {
	inboxRules,
	mentionsIn,
	normaliseEmail,
	personKey,
	trustOf,
	type Attachment,
	type EdgeDraft
} from '../domain/item';
import { addressTarget, admits, type MailRefusal } from '../domain/mail-address';
import type { Arrived } from '../ports/agent-homes';
import { contentHashOf } from './content-hash';
import type { ArrivalDependencies } from './dependencies';

export const emailRules = {
	/** Cloudflare Email Routing accepts up to 25 MiB; an agent's inbox takes the first 10. */
	rawBytes: 10 * 1024 * 1024
} as const;

export interface ReceiveEmailInput {
	/** The envelope recipient (RCPT TO): which agent it is for. */
	readonly to: string;
	/** The envelope sender (MAIL FROM). Kept as metadata; the From header names the author. */
	readonly from: string;
	readonly raw: Uint8Array;
}

/** Why mail was turned away. The Worker rejects it at SMTP time with the message, so it bounces. */
export type EmailRefusal = 'disabled' | 'unknown_recipient' | 'too_large' | MailRefusal;

const refusals: Record<MailRefusal, string> = {
	revoked: 'This address is no longer in use.',
	expired: 'This address has expired.',
	sender: 'This address does not take mail from you.'
};

export type ReceiveEmailResult =
	{ ok: true; value: Arrived } | { ok: false; reason: EmailRefusal; message: string };

/**
 * Mail to an address the agent issued (`<local part>@<agent domain>`, ADR 0007) arrives in that
 * agent's inbox. The route says which agent and which address; the agent's home says whether that
 * address still takes mail from this sender. Then the raw message and each
 * attachment are kept in R2, and the home stores the item once (keyed by Message-ID), its `post`
 * receipt by `person:<from>`, and its edges — the thread it belongs to, who else it was sent to, what
 * it replies to, and the addresses it names. No model runs.
 *
 * Trust is decided here and only here: mail is an instruction only when the receiving server vouched
 * for the From address and it is one of the owners' verified addresses. Everything else is content.
 */
export async function receiveEmail(
	deps: ArrivalDependencies,
	input: ReceiveEmailInput
): Promise<ReceiveEmailResult> {
	if (!deps.emailDomain) {
		return { ok: false, reason: 'disabled', message: 'Agent email is not switched on here.' };
	}
	const unknown = {
		ok: false,
		reason: 'unknown_recipient',
		message: 'No agent at that address.'
	} as const;
	const localPart = localPartAt(input.to, deps.emailDomain);
	const route = localPart ? await deps.routes.find(localPart) : null;
	if (!localPart || !route) return unknown;
	if (input.raw.byteLength > emailRules.rawBytes) {
		return {
			ok: false,
			reason: 'too_large',
			message: `An agent takes mail up to ${emailRules.rawBytes / 1024 / 1024} MiB.`
		};
	}

	// The headers first: they say who it is from, whether the receiving server vouched for that, and
	// which message it is. A refused or repeated message goes no further: its body is never decoded
	// and nothing of it is stored (agents stage 5).
	const head = parseEmailHead(input.raw);
	const sender = head.from?.email ?? normaliseEmail(input.from) ?? input.from;
	const authenticated = isSenderAuthenticated(head);
	const contentHash = await contentHashOf(input.raw);
	// The home says whether the address still takes mail from this sender, who owns it, and whether
	// this message already arrived. One call; no directory read: a home that was never born answers
	// null, like an address it never issued.
	const admission = await deps.homes.admission(route.agentId, route.addressId, {
		author: personKey(sender),
		externalId: head.messageId ?? contentHash
	});
	if (!admission) return unknown;
	const issued = admission.address;
	const admitted = admits(issued, sender, deps.now(), authenticated);
	if (!admitted.ok) {
		return { ok: false, reason: admitted.reason, message: refusals[admitted.reason] };
	}
	if (admission.earlier) return { ok: true, value: admission.earlier };
	const agentId = route.agentId;

	const email = parseEmail(input.raw);
	const [rawKey, attachments, isOwner] = await Promise.all([
		deps.attachments.put(agentId, input.raw, 'message/rfc822'),
		Promise.all(
			email.attachments.map(async (file): Promise<Attachment> => ({
				key: await deps.attachments.put(agentId, file.bytes, file.type),
				name: file.name,
				type: file.type,
				size: file.bytes.byteLength
			}))
		),
		// Only mail the receiving server vouched for can be an instruction, so only it costs a look
		// at whether its sender is an owner.
		authenticated ? deps.owners.isOwnerAddress(admission.organizationId, sender) : false
	]);

	const ownAddress = (address: EmailAddress) =>
		localPartAt(address.email, deps.emailDomain) === localPart;
	const recipients = [...email.to, ...email.cc].filter((address) => !ownAddress(address));
	const truncated = email.text.length > inboxRules.bodyMax;
	const body = truncated ? email.text.slice(0, inboxRules.bodyMax) : email.text;

	// A recipient named in the body is already a `sent-to` edge; naming them again costs two rows and
	// says nothing new. Nor is the sender a mention of themselves (a signature line).
	const sentTo = recipients.map((address) => personKey(address.email));
	const edges: EdgeDraft[] = [
		// Which of the agent's addresses it came through: who it was given to says who leaked it.
		{ kind: 'via', to: addressTarget(agentId, issued.id) },
		...(email.inReplyTo ? [{ kind: 'reply-to', to: `email:${email.inReplyTo}` }] : []),
		...sentTo.map((to) => ({ kind: 'sent-to', to })),
		...mentionsIn(`${email.subject ?? ''}\n${body}`)
			.filter((key) => key !== personKey(sender) && !sentTo.includes(key))
			.map((key) => ({ kind: 'mentions', to: key }))
	];
	const labels = Object.fromEntries(
		recipients.flatMap((address) =>
			address.name ? [[personKey(address.email), address.name]] : []
		)
	);

	const value = await deps.homes.arrive(agentId, {
		at: deps.now(),
		draft: {
			channel: 'email',
			locale: `email:${threadRootOf(email) ?? contentHash}`,
			author: personKey(sender),
			authorLabel: email.from?.name ?? null,
			trust: trustOf({
				kind: 'email',
				from: sender,
				authenticated,
				ownerAddresses: isOwner ? [sender] : []
			}),
			subject: email.subject,
			body,
			contentHash,
			externalId: email.messageId,
			attachments,
			meta: {
				messageId: email.messageId,
				inReplyTo: email.inReplyTo,
				references: email.references,
				to: email.to,
				cc: email.cc,
				date: email.date?.toISOString() ?? null,
				envelope: { from: input.from, to: input.to },
				via: { addressId: issued.id, givenTo: issued.givenTo },
				authenticated,
				raw: rawKey,
				...(truncated ? { truncated: true } : {}),
				headers: email.headers
			},
			edges,
			labels
		}
	});
	return { ok: true, value };
}
