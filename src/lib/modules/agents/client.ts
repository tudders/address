// The only browser-safe entry point for agents: pure domain values and UI.

export {
	addressOf,
	handleRules,
	pageRules,
	isHandle,
	type AgentAddress,
	type AgentListing,
	type AgentProfile,
	type Handle
} from './domain/agent';
export { verbs, type Receipt, type Verb, type WitnessType } from './domain/receipt';
export {
	isSettled,
	messageRules,
	messageStatuses,
	type Message,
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
export { hookRules } from './domain/hook';

export { default as AgentDirectory } from './ui/agent-directory.svelte';
export { default as AgentHomeView } from './ui/agent-home.svelte';
