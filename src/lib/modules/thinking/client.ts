// The only browser-safe entry point for thinking: pure domain values and UI.

export { budgetRules, defaultDailyBudget, dayOf } from './domain/budget';
export { formatUsd, microUsdPerUsd, usdToMicro, type MicroUsd } from './domain/money';
export type { AgentRef } from './domain/agent';
export {
	capabilitiesOf,
	isFree,
	isSelectable,
	modelCapabilities,
	modelTiers,
	reasoningEfforts,
	tierOf,
	type Citation,
	type ModelCapability,
	type ModelEvidence,
	type ModelId,
	type ModelProfile,
	type ModelTier,
	type ReasoningEffort,
	type ThinkingMessage,
	type TokenUsage,
	type ToolCall,
	type ToolChoice,
	type ToolDefinition
} from './domain/model';
export type { ModelList } from './ports/model-catalogue';
export {
	verdicts,
	type ContentPart,
	type InstructionPart,
	type PromptPart,
	type ScreenedPart,
	type SelfPart,
	type Screening,
	type ToolResultPart,
	type Trust,
	type Verdict
} from './domain/prompt';
export { refusalCodes, type Refusal, type RefusalCode } from './domain/refusal';
export {
	routingRules,
	type StoredSettings,
	type TaskRoute,
	type ThinkingSettings
} from './domain/routing';
export { taskKinds, taskRules, tasks, type KnownTask, type TaskKind } from './domain/task';
export {
	outcomes,
	type AgentBudget,
	type DailyTotal,
	type Outcome,
	type UsageRecord,
	type UsageReport
} from './domain/usage';

export { default as ThinkingSettingsView } from './ui/thinking-settings.svelte';
export { default as ThinkingOverviewView } from './ui/thinking-overview.svelte';
export { default as UsageReportView } from './ui/usage-report.svelte';
