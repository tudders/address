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

export { default as AgentDirectory } from './ui/agent-directory.svelte';
export { default as AgentHomeView } from './ui/agent-home.svelte';
