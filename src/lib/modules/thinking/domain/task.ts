import type { ModelCapability, ModelTier, ReasoningEffort } from './model';

// A task is what the thinking is for. The kind decides which models are tried, in what order, and how
// long an answer may be. The list is open: any well-formed kind can be asked for and given its own
// route in settings. A kind with no route of its own is routed like a chat reply.

export const taskKinds = ['reply', 'plan', 'summarise', 'classify', 'reason', 'extract'] as const;

export type KnownTask = (typeof taskKinds)[number];

/** A known kind or any other well-formed one. */
export type TaskKind = KnownTask | (string & {});

export { reasoningEfforts, type ReasoningEffort } from './model';

export interface TaskProfile {
	readonly label: string;
	readonly description: string;
	/** The answer length cap. It bounds the cost estimate, so it bounds overshoot of a budget. */
	readonly maxOutputTokens: number;
	/**
	 * How much a reasoning model may think before it answers. A task that sets nothing leaves the
	 * model its default; what is sent is fitted to the model (`fitReasoning`).
	 */
	readonly reasoning?: ReasoningEffort;
	/** What a model must be able to do for this task, beyond the list's own rule (tools and search). */
	readonly needs: readonly ModelCapability[];
	/** The tiers its default route is drawn from, when the list has any (`defaultRoute`). */
	readonly tiers: readonly ModelTier[];
}

const everyday: readonly ModelTier[] = ['economy'];

export const tasks: Readonly<Record<KnownTask, TaskProfile>> = {
	reply: {
		label: 'Chat reply',
		description: 'Answering the owner in conversation. Fast and cheap matters most.',
		maxOutputTokens: 1_024,
		needs: [],
		tiers: everyday
	},
	plan: {
		label: 'Plan and use tools',
		description: 'Deciding what to do next and which tools to call.',
		// Per step: a turn is a loop of model calls (recall R2), each answer at most this long.
		maxOutputTokens: 4_096,
		// Recall R2, decision 10: a turn acts through native tool calls and answers in plain text, so
		// it no longer needs a model that answers to a JSON Schema. A little reasoning, not the model's
		// default, which spent whole answers thinking on some models (`session-handover.md`).
		reasoning: 'low',
		needs: [],
		tiers: everyday
	},
	summarise: {
		label: 'Summarise',
		description: 'Condensing a thread, an inbox, or a document.',
		maxOutputTokens: 1_024,
		needs: [],
		tiers: everyday
	},
	classify: {
		label: 'Classify',
		description: 'Sorting, tagging, and yes-or-no judgements.',
		maxOutputTokens: 256,
		needs: [],
		tiers: everyday
	},
	reason: {
		label: 'Hard reasoning',
		description: 'The occasional problem worth the most capable model.',
		maxOutputTokens: 8_192,
		needs: [],
		tiers: ['standard', 'flagship']
	},
	extract: {
		label: 'Extract facts',
		description: 'Turning what the agent is told into dated facts it can recall later.',
		// A batch is 20 items; mail answers about 400 bytes each (recall plan, model cost), so 2,048
		// would leave a full batch no headroom, and a cut answer is unreadable.
		maxOutputTokens: 4_096,
		// Extraction copies facts and their spans out of text it is given; it needs no reasoning. Left to
		// their default, Haiku 5.5 and Muse Ember spent the whole 4,096 reasoning on a batch of 20 and
		// answered nothing (recall R1's evaluation, 2026-12-14).
		reasoning: 'none',
		needs: [],
		tiers: everyday
	}
};

/** The route an unrouted kind borrows. */
export const fallbackTask: KnownTask = 'reply';

export const taskRules = {
	pattern: '^[a-z][a-z0-9-]{0,31}$',
	description: 'Lowercase letters, digits, and hyphens; starts with a letter; up to 32 characters.'
} as const;

const taskPattern = new RegExp(taskRules.pattern);

export function isTaskKind(value: string): value is TaskKind {
	return taskPattern.test(value);
}

export function isKnownTask(value: string): value is KnownTask {
	return (taskKinds as readonly string[]).includes(value);
}

export function profileOf(task: TaskKind): TaskProfile {
	return isKnownTask(task) ? tasks[task] : tasks[fallbackTask];
}
