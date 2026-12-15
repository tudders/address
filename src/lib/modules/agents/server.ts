// The only server entry point for agents. Routes import this and nothing deeper.

import type { Page } from '$lib/shared/keyset-cursor';
import { createAgentHomes, createTurnHomes } from './adapters/cloudflare/agent-homes';
import { createExtractHomes } from './adapters/cloudflare/extract-homes';
import { createKvMailRoutes } from './adapters/cloudflare/kv-mail-routes';
import { createAgentDirectory } from './adapters/d1/agent-directory';
import { createAttachmentStore } from './adapters/r2/attachment-store';
import { amendAgent, type AmendAgentInput, type AmendAgentResult } from './application/amend-agent';
import { birthAgent, type BirthAgentInput, type BirthAgentResult } from './application/birth-agent';
import { closeViewer, type ViewerClosed } from './application/close-viewer';
import {
	decideApproval,
	type DecideApprovalInput,
	type DecideApprovalResult
} from './application/decide-approval';
import {
	issueAddress,
	revokeAddress,
	type IssueAddressInput,
	type IssueAddressResult,
	type RevokeAddressInput,
	type RevokeAddressResult
} from './application/manage-addresses';
import {
	issueHook,
	revokeHook,
	type HookPlaces,
	type IssueHookInput,
	type IssueHookResult,
	type RevokeHookInput,
	type RevokeHookResult
} from './application/manage-hooks';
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
import {
	sendMessage,
	type SendMessageInput,
	type SendMessageResult
} from './application/send-message';
import { isAgentId, newAgentId, pageLimit, type AgentListing } from './domain/agent';
import { AgentNotFoundError } from './domain/errors';
import { localPartFor } from './domain/mail-address';
import type { ArrivalDependencies } from './application/dependencies';
import type { Arrived } from './ports/agent-homes';
import type { OwnerContacts } from './ports/arrivals';
import type { ExtractHomes } from './ports/extract-homes';
import type { TurnHomes } from './ports/turn-homes';
import type { TranscriptSegment } from './ports/voice';

export {
	AddressNotFoundError,
	AgentLimitError,
	AgentNotFoundError,
	AgentsError,
	ApprovalConflictError,
	ApprovalNotFoundError,
	BirthConflictError,
	ClientIdConflictError,
	HomeUnavailableError,
	HookNotConfiguredError,
	HookNotFoundError,
	InvalidAddressRequestError,
	InvalidAmendmentError,
	InvalidArrivalError,
	InvalidBirthError,
	InvalidCursorError,
	InvalidHookRequestError,
	InvalidInboxQueryError,
	InvalidMessageError,
	InvalidSignatureError,
	ItemNotFoundError,
	statusOf
} from './domain/errors';
export type { AmendAgentInput, AmendAgentResult } from './application/amend-agent';
export type { BirthAgentInput, BirthAgentResult } from './application/birth-agent';
export type { ViewerClosed } from './application/close-viewer';
export type { DecideApprovalInput, DecideApprovalResult } from './application/decide-approval';
export type {
	IssueAddressInput,
	IssueAddressResult,
	RevokeAddressInput,
	RevokeAddressResult
} from './application/manage-addresses';
export type {
	HookPlaces,
	IssueHookInput,
	IssueHookResult,
	RevokeHookInput,
	RevokeHookResult
} from './application/manage-hooks';
export type { IssuedAddress } from './domain/mail-address';
export type { HookScope, HookTrust, IssuedHook } from './domain/hook';
export { isAgentId };
export type { InboxRequest, OpenedHome } from './application/open-home';
export type {
	MailArrival,
	ReceiveEmailInput,
	ReceiveEmailResult
} from './application/receive-email';
export {
	hookRefusalStatus,
	type DeliveryRefusal,
	type HookArrival,
	type ReceiveHookInput,
	type ReceiveHookResult
} from './application/receive-hook';
export type { SendMessageInput, SendMessageResult } from './application/send-message';
export type {
	AgentOpening,
	Arrived,
	FixtureForum,
	ItemRecall,
	ItemView,
	LatestMessages,
	LegacyHook,
	ListedHook,
	LoadedRecallFixture,
	RecallFixtureOptions
} from './ports/agent-homes';
export type { OwnerContacts } from './ports/arrivals';
export type { TranscriptSegment } from './ports/voice';

// Live chat (agents stage 8). The upgrade route and the membership hook live in composition
// (`live.ts`): they join this module to `auth`'s member row and membership events.
export {
	closingFrame,
	leaseUntil,
	liveCloseCodes,
	liveClosings,
	liveRules,
	type LiveCloseReason,
	type LiveFrame,
	type LiveViewer
} from './domain/live';
// What the consumer's relay previews (`composition/live-relay.ts`), and the reply it settles.
export { replyText, sayStream } from './domain/say-stream';

// The turns pipeline (agents stage 6). The consumer in composition (`turns.ts`, `/hooks/turns`)
// reads the Queue message, asks the home through `createTurnHomes`, and never reaches deeper.
export {
	actionReasonText,
	actionSummary,
	dispatchOf,
	placeIdOf,
	placeKeyOf,
	type Action,
	type ActionInput,
	type ActionOutcome,
	type ActionReason,
	type ActionResult,
	type ActionStatus,
	type ActionTool,
	type Dispatch,
	type PlaceKey
} from './domain/action';
export {
	approvalDecisions,
	approvalStatuses,
	isApprovalDecision,
	isApprovalStatus,
	type Approval,
	type ApprovalDecision,
	type ApprovalReason,
	type ApprovalStatus,
	type ApprovalView,
	type Resolved
} from './domain/approval';
export { actionRules, gateFor, gateResultOf, type Gate } from './domain/policy';
export {
	turnFinalInstruction,
	turnInstructions,
	type Proposal,
	type ResolvedProposal
} from './domain/proposal';
export {
	isTainted,
	turnRules,
	type HomeMeter,
	type Initiator,
	type TurnChannel,
	type TurnAgent,
	type TurnContext,
	type TurnPart
} from './domain/turn';
export type { TurnOutcome } from './domain/message';
export type {
	ActionContext,
	Completed,
	Proposed,
	ReadRecord,
	RecallMeter,
	RecallReply,
	RecordedRead,
	Settled,
	TurnHomes,
	TurnNotes
} from './ports/turn-homes';

// The turn's tools (recall R2, seam 3): what composition offers the model, reads its calls with,
// and answers them in.
export {
	actionToolNames,
	quoteOf,
	readToolCall,
	recallToolNames,
	turnToolRules,
	turnTools,
	unfinishedReply,
	withSources,
	type ActionToolName,
	type AnswerHeader,
	type ClaimRow,
	type ContentPiece,
	type ListedThread,
	type Quote,
	type QuoteSource,
	type ReadRow,
	type RecallCall,
	type RecallToolName,
	type ResolveRow,
	type SourceRef,
	type TailRow,
	type ThreadPost,
	type ToolAnswer,
	type ToolCallReading,
	type ToolData,
	type ToolError,
	type ToolShape,
	type TurnToolCall,
	type TurnToolName
} from './domain/turn-tools';
export {
	parseTurnMessage,
	queueTurns,
	type TurnMessage,
	type TurnQueue
} from './adapters/cloudflare/queue-turns';

// The extraction pipeline (recall R1). The consumer in composition (`extract.ts`, `/hooks/extract`)
// validates the extractor's answer here before the home keeps any of it.
export {
	advanceWatermark,
	alwaysHubs,
	claimDropReasons,
	defaultRecallSettings,
	droppedCount,
	extractionPolicy,
	isAlwaysHub,
	isNodeKey,
	itemExtractionOf,
	nodeDropReasons,
	normaliseAlias,
	parseExtractionAnswer,
	recallDateOf,
	recallRules,
	validateExtraction,
	type Claim,
	type ClaimDraft,
	type ClaimDropReason,
	type CitedRead,
	type ClaimView,
	type ExtractableItem,
	type ExtractionAnswer,
	type ExtractionBatch,
	type ExtractionDropped,
	type ExtractionPolicy,
	type ExtractionSubject,
	type ExtractionWrite,
	type ItemExtraction,
	type ItemWrite,
	type Node,
	type NodeDraft,
	type NodeDropReason,
	type NodeView,
	type NotExtractedReason,
	type PolicyReason,
	type ReadPointer,
	type ReadPointerView,
	type RecallChange,
	type RecallSettings,
	type RecallStatus,
	type StoredRecallSettings,
	type TurnRecall,
	type ValidatedExtraction,
	type Window
} from './domain/recall';
export type { ExtractHomes, ExtractPointer, RecordedExtraction } from './ports/extract-homes';
export {
	parseExtractPointer,
	queueExtract,
	type ExtractQueue
} from './adapters/cloudflare/queue-extract';

export {
	checkAuthority,
	type AuthorityDependencies,
	type AuthorityLost
} from './application/check-authority';
export type { Memberships } from './ports/memberships';

/**
 * The agents' homes as the turns consumer calls them: by agent id, internal only. Never hand this
 * to anything a person's request reaches.
 */
export function turnHomesFor(env: Env): TurnHomes {
	return createTurnHomes(env.AGENT_HOME);
}

/**
 * The agents' homes as the extraction consumer calls them (recall R1): by agent id, internal only.
 * Never hand this to anything a person's request reaches.
 */
export function extractHomesFor(env: Env): ExtractHomes {
	return createExtractHomes(env.AGENT_HOME);
}

/** Nobody may instruct by email unless told who the owners are: without this, all mail is content. */
const noOwners: OwnerContacts = { isOwnerAddress: async () => false };

/** No hook may post anywhere unless told where the places are: without this, issuing one fails. */
const noPlaces: HookPlaces = { resolve: async () => null };

/** The configured agent mail domain, or null when email is switched off. */
export function agentEmailDomain(env: Env): string | null {
	return env.AGENT_EMAIL_DOMAIN?.trim().toLowerCase() || null;
}

export function createAgents(
	env: Env,
	options: { owners?: OwnerContacts; places?: HookPlaces } = {}
) {
	const directory = createAgentDirectory(env.DB);
	const deps: ArrivalDependencies = {
		directory,
		// The directory is read only to adopt a home born before stage 4, once.
		homes: createAgentHomes(env.AGENT_HOME, { ownerOf: (agentId) => directory.findById(agentId) }),
		routes: createKvMailRoutes(env.MAIL_ROUTES),
		newAgentId: () => newAgentId(),
		newId: () => crypto.randomUUID(),
		newLocalPart: (name) => localPartFor(name),
		now: () => new Date(),
		attachments: createAttachmentStore(env.FILES),
		owners: options.owners ?? noOwners,
		emailDomain: agentEmailDomain(env)
	};

	return {
		birth: (input: BirthAgentInput): Promise<BirthAgentResult> => birthAgent(deps, input),
		amend: (input: AmendAgentInput): Promise<AmendAgentResult> => amendAgent(deps, input),
		/** Stores the owner's message in the agent's home and returns; the reply arrives later. */
		send: (input: SendMessageInput): Promise<SendMessageResult> => sendMessage(deps, input),
		/**
		 * A signed delivery to one of the agent's hooks: verified and stored in one home call. An
		 * `instruction` hook's delivery starts a turn from the home's alarm, as chat does.
		 */
		receiveHook: (input: ReceiveHookInput): Promise<ReceiveHookResult> => receiveHook(deps, input),
		/** Mail to an issued address at the agent domain, from the Worker's `email` handler. */
		receiveEmail: (input: ReceiveEmailInput): Promise<ReceiveEmailResult> =>
			receiveEmail(deps, input),
		/** A voice transcript segment, for whichever telephony adapter is added. */
		receiveTranscript: (segment: TranscriptSegment): Promise<Arrived> =>
			receiveTranscript(deps, segment),
		/** Gives a new webhook to one outside system, with a `grant` receipt. Its secret, once. */
		issueHook: (input: IssueHookInput): Promise<IssueHookResult> =>
			issueHook({ ...deps, places: options.places ?? noPlaces }, input),
		/** Takes one webhook back; its deliveries and waiting actions are refused from then on. */
		revokeHook: (input: RevokeHookInput): Promise<RevokeHookResult> => revokeHook(deps, input),
		/** Gives out a new mail address for the agent, with a `grant` receipt. */
		issueAddress: (input: IssueAddressInput): Promise<IssueAddressResult> =>
			issueAddress(deps, input),
		/** Takes an address back; mail to it is turned away from that moment. */
		revokeAddress: (input: RevokeAddressInput): Promise<RevokeAddressResult> =>
			revokeAddress(deps, input),
		/**
		 * An admin grants or revokes an action that waits. Whether the caller may (`agent: manage`) is
		 * checked before this, where the session is.
		 */
		decideApproval: async (input: DecideApprovalInput): Promise<DecideApprovalResult> =>
			isAgentId(input.agentId)
				? decideApproval(deps, input)
				: { ok: false, error: new AgentNotFoundError() },
		/**
		 * Closes a viewer's live sockets on every agent of an organisation they were removed from
		 * (stage 8): one directory read and up to five home calls. Whether they were removed is the
		 * caller's to know; this is never reached from a person's own request.
		 */
		closeViewer: (organizationId: string, viewer: `user:${string}`): Promise<ViewerClosed> =>
			closeViewer(deps, { organizationId, viewer }),
		/** One page of the organisation's agents, newest first. */
		list: (
			organizationId: string,
			cursor: string | null = null,
			limit?: number
		): Promise<Page<AgentListing>> =>
			deps.directory.listForOrganisation(organizationId, cursor, pageLimit(limit)),
		/**
		 * One indexed directory read. For callers that are not yet agent paths (thinking pages, acting
		 * in a place); agent paths ask the home, which checks ownership itself.
		 */
		find: (organizationId: string, agentId: string): Promise<AgentListing | null> =>
			isAgentId(agentId)
				? deps.directory.findInOrganisation(organizationId, agentId)
				: Promise.resolve(null),
		/** Reads nothing until asked; null only for something that can never be an agent id. */
		open: (organizationId: string, agentId: string): OpenedHome | null =>
			isAgentId(agentId) ? openHome(deps, { organizationId, agentId }) : null
	};
}

export type Agents = ReturnType<typeof createAgents>;
