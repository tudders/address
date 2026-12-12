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
import type { MailRefusal } from '../domain/mail-address';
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

/**
 * What became of mail the home took: the item (the first one, for a message already stored), and
 * what the route reports as `security` points. Never the body, the subject, or an address.
 */
export interface MailArrival extends Arrived {
	readonly agentId: string;
	/** A message already stored arrived through another of the agent's addresses (stage 7). */
	readonly secondPath: boolean;
	/** …and this copy's own evidence would have made it an instruction, but the item stays content. */
	readonly trustNotUpgraded: boolean;
}

export type ReceiveEmailResult =
	| { ok: true; value: MailArrival }
	| {
			ok: false;
			reason: EmailRefusal;
			message: string;
			/** The agent the address routed to, once known: for the route's `security` point. */
			agentId?: string;
			/** Refused by `arrive`'s re-check: the address changed after `admit` let the mail in. */
			rechecked?: boolean;
	  };

/**
 * Mail to an address the agent issued (`<local part>@<agent domain>`, ADR 0007) arrives in that
 * agent's inbox. The route says which agent and which address; the agent's home says whether that
 * address still takes mail from this sender (`admit`). Then the raw message and each attachment are
 * kept in R2, and the home stores the item once (keyed by Message-ID), its `post` receipt by
 * `person:<from>`, and its edges — the path it came by, the thread it belongs to, who else it was
 * sent to, what it replies to, and the addresses it names — re-checking admission in the same
 * transaction (`arrive`). Two home calls: a redelivery or a refusal stops before its body is parsed
 * or written to R2 (stage 7, decision 6). No model runs here; owner mail starts a turn from the
 * home's alarm, as chat does.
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
	// this message already arrived; for a message that did, through another of the agent's
	// addresses, it records that path too (stage 7, decision 5). One call; no directory read: a
	// home that was never born answers null, like an address it never issued.
	const agentId = route.agentId;
	const author = personKey(sender);
	const admission = await deps.homes.admit(agentId, route.addressId, {
		author,
		externalId: head.messageId ?? contentHash,
		sender,
		authenticated,
		at: deps.now()
	});
	if (!admission) return unknown;
	if (!admission.ok) {
		return { ok: false, reason: admission.reason, message: refusals[admission.reason], agentId };
	}
	const issued = admission.address;
	// Whether this copy's own evidence makes it an instruction. Only mail the receiving server
	// vouched for can be, so only it costs a look at whether its sender is an owner.
	const fromOwner = async () =>
		authenticated && (await deps.owners.isOwnerAddress(admission.organizationId, sender));

	if (admission.earlier) {
		// Trust never upgrades: the item keeps the trust its first arrival fixed, and no turn starts.
		const { earlier, newPath } = admission;
		const upgradeRefused = newPath && earlier.item.trust !== 'instruction' && (await fromOwner());
		return {
			ok: true,
			value: { ...earlier, agentId, secondPath: newPath, trustNotUpgraded: upgradeRefused }
		};
	}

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
		fromOwner()
	]);

	const ownAddress = (address: EmailAddress) =>
		localPartAt(address.email, deps.emailDomain) === localPart;
	const recipients = [...email.to, ...email.cc].filter((address) => !ownAddress(address));
	const truncated = email.text.length > inboxRules.bodyMax;
	const body = truncated ? email.text.slice(0, inboxRules.bodyMax) : email.text;

	// A recipient named in the body is already a `sent-to` edge; naming them again costs two rows and
	// says nothing new. Nor is the sender a mention of themselves (a signature line).
	const sentTo = recipients.map((address) => personKey(address.email));
	// Which of the agent's addresses it came through is not drafted here: the home writes that `via`
	// edge from `arrival.via`, with the item or onto the item a first copy stored (stage 7).
	const edges: EdgeDraft[] = [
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

	const trust = trustOf({
		kind: 'email',
		from: sender,
		authenticated,
		ownerAddresses: isOwner ? [sender] : []
	});
	// The home re-runs admission inside the transaction that stores the item (`via`), so an address
	// revoked since `admit` stores nothing, and the mail bounces.
	const arrived = await deps.homes.arrive(agentId, {
		at: deps.now(),
		via: { addressId: issued.id, sender, authenticated },
		draft: {
			channel: 'email',
			locale: `email:${threadRootOf(email) ?? contentHash}`,
			author,
			authorLabel: email.from?.name ?? null,
			trust,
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
	if (!arrived) return unknown;
	if ('refused' in arrived) {
		const reason = arrived.refused;
		return { ok: false, reason, message: refusals[reason], agentId, rechecked: true };
	}
	// Two copies raced past `admit`: the second found the first item and added only its own path.
	const secondPath = arrived.duplicate;
	return {
		ok: true,
		value: {
			...arrived,
			agentId,
			secondPath,
			trustNotUpgraded:
				secondPath && arrived.item.trust !== 'instruction' && trust === 'instruction'
		}
	};
}
