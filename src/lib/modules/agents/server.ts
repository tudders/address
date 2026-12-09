// The only server entry point for agents. Routes import this and nothing deeper.

import type { Page } from '$lib/shared/keyset-cursor';
import { createAgentHomes } from './adapters/cloudflare/agent-homes';
import { createAgentDirectory } from './adapters/d1/agent-directory';
import { createAttachmentStore } from './adapters/r2/attachment-store';
import { hookVerifier } from './adapters/webhooks/hook-verifier';
import { amendAgent, type AmendAgentInput, type AmendAgentResult } from './application/amend-agent';
import { birthAgent, type BirthAgentInput, type BirthAgentResult } from './application/birth-agent';
import { openHome, type OpenedHome } from './application/open-home';
import {
	receiveEmail,
	type ReceiveEmailInput,
	type ReceiveEmailResult
} from './application/receive-email';
import {
	receiveHook,
	type ReceiveHookInput,
	type ReceiveHookResult
} from './application/receive-hook';
import { receiveTranscript } from './application/receive-transcript';
import { rotateHook, type RotateHookInput, type RotateHookResult } from './application/rotate-hook';
import {
	sendMessage,
	type SendMessageInput,
	type SendMessageResult
} from './application/send-message';
import { pageLimit, type AgentListing } from './domain/agent';
import type { ArrivalDependencies } from './application/dependencies';
import type { Arrived } from './ports/agent-homes';
import type { OwnerContacts } from './ports/arrivals';
import type { TranscriptSegment } from './ports/voice';

export {
	AgentNotFoundError,
	AgentsError,
	ClientIdConflictError,
	HandleTakenError,
	HomeUnavailableError,
	HookNotConfiguredError,
	InvalidAmendmentError,
	InvalidArrivalError,
	InvalidBirthError,
	InvalidInboxQueryError,
	InvalidMessageError,
	InvalidSignatureError,
	ItemNotFoundError,
	statusOf
} from './domain/errors';
export type { AmendAgentInput, AmendAgentResult } from './application/amend-agent';
export type { BirthAgentInput, BirthAgentResult } from './application/birth-agent';
export type { InboxRequest, OpenedHome } from './application/open-home';
export type { ReceiveEmailInput, ReceiveEmailResult } from './application/receive-email';
export type { ReceiveHookInput, ReceiveHookResult } from './application/receive-hook';
export type { RotateHookInput, RotateHookResult } from './application/rotate-hook';
export type { SendMessageInput, SendMessageResult } from './application/send-message';
export type { Arrived, HookSecret, ItemView } from './ports/agent-homes';
export type { OwnerContacts } from './ports/arrivals';
export type { TranscriptSegment } from './ports/voice';

/** Nobody may instruct by email unless told who the owners are: without this, all mail is content. */
const noOwners: OwnerContacts = { verifiedEmails: async () => [] };

/** The configured agent mail domain, or null when email is switched off. */
export function agentEmailDomain(env: Env): string | null {
	return env.AGENT_EMAIL_DOMAIN?.trim().toLowerCase() || null;
}

export function createAgents(env: Env, options: { owners?: OwnerContacts } = {}) {
	const deps: ArrivalDependencies = {
		directory: createAgentDirectory(env.DB),
		homes: createAgentHomes(env.AGENT_HOME),
		newId: () => crypto.randomUUID(),
		now: () => new Date(),
		attachments: createAttachmentStore(env.FILES),
		hookVerifier,
		owners: options.owners ?? noOwners,
		emailDomain: agentEmailDomain(env)
	};

	return {
		birth: (input: BirthAgentInput): Promise<BirthAgentResult> => birthAgent(deps, input),
		amend: (input: AmendAgentInput): Promise<AmendAgentResult> => amendAgent(deps, input),
		/** Stores the owner's message in the agent's home and returns; the reply arrives later. */
		send: (input: SendMessageInput): Promise<SendMessageResult> => sendMessage(deps, input),
		/** A signed delivery to the agent's own webhook. Verified, then stored; nothing thinks. */
		receiveHook: (input: ReceiveHookInput): Promise<ReceiveHookResult> => receiveHook(deps, input),
		/** Mail to `<handle>@<agent domain>`, from the Worker's `email` handler. */
		receiveEmail: (input: ReceiveEmailInput): Promise<ReceiveEmailResult> =>
			receiveEmail(deps, input),
		/** A voice transcript segment, for whichever telephony adapter is added. */
		receiveTranscript: (segment: TranscriptSegment): Promise<Arrived> =>
			receiveTranscript(deps, segment),
		/** Makes a new webhook signing secret for the agent; the old one stops working at once. */
		rotateHook: (input: RotateHookInput): Promise<RotateHookResult> => rotateHook(deps, input),
		/** One page of the organisation's agents, newest first. */
		list: (
			organizationId: string,
			cursor: string | null = null,
			limit?: number
		): Promise<Page<AgentListing>> =>
			deps.directory.listForOrganisation(organizationId, cursor, pageLimit(limit)),
		/** One indexed read. Use it to check ownership without waking the agent's home. */
		find: (organizationId: string, handle: string): Promise<AgentListing | null> =>
			deps.directory.findInOrganisation(organizationId, handle),
		open: (organizationId: string, handle: string): Promise<OpenedHome | null> =>
			openHome(deps, { organizationId, handle })
	};
}

export type Agents = ReturnType<typeof createAgents>;
