// The only browser-safe entry point for agents: pure domain values and UI.

export {
	addressOf,
	agentRules,
	isAgentId,
	pageRules,
	type AgentAddress,
	type AgentId,
	type AgentListing,
	type AgentProfile
} from './domain/agent';
export { mailAddressRules, type IssuedAddress, type MailPolicy } from './domain/mail-address';
export { verbs, type Receipt, type Verb, type WitnessType } from './domain/receipt';
export {
	isSettled,
	messageRules,
	messageStatuses,
	type Message,
	type MessageAnswering,
	type MessageStatus
} from './domain/message';

export {
	edgeKinds,
	inboxRules,
	knownChannels,
	trustLevels,
	type Attachment,
	type Channel,
	type Edge,
	type Entity,
	type InboxEntry,
	type Item,
	type SnippetPart,
	type Trust
} from './domain/item';
export {
	defaultRecallSettings,
	type CitedRead,
	type ClaimView,
	type ItemExtraction,
	type NodeView,
	type NotExtractedReason,
	type ReadPointerView,
	type RecallChange,
	type RecallSettings,
	type RecallStatus,
	type TurnRecall
} from './domain/recall';
export {
	hookRules,
	hookTools,
	legacyHookId,
	type HookScope,
	type HookTool,
	type HookTrust,
	type IssuedHook
} from './domain/hook';
export {
	approvalReasonText,
	approvalStatuses,
	type ApprovalReason,
	type ApprovalStatus,
	type ApprovalView
} from './domain/approval';

export { liveCloseCodes, liveRules, type LiveCloseReason, type LiveFrame } from './domain/live';

export { default as AgentDirectory } from './ui/agent-directory.svelte';
export { default as AgentHomeView } from './ui/agent-home.svelte';
export { default as AgentMemoryView } from './ui/agent-memory.svelte';
