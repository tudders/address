// A task is what the thinking is for. The kind decides which models are tried, in what order, and how
// long an answer may be. The list is open: any well-formed kind can be asked for and given its own
// route in settings. A kind with no route of its own is routed like a chat reply.

export const taskKinds = ['reply', 'plan', 'summarise', 'classify', 'reason', 'extract'] as const;

export type KnownTask = (typeof taskKinds)[number];

/** A known kind or any other well-formed one. */
export type TaskKind = KnownTask | (string & {});

/**
 * How much a reasoning model may think before it answers. `none` asks for no reasoning, and a model
 * that must reason does the least it can. A task that sets nothing leaves the model its default.
 */
export const reasoningEfforts = ['none', 'minimal', 'low', 'medium', 'high'] as const;
export type ReasoningEffort = (typeof reasoningEfforts)[number];

export interface TaskProfile {
	readonly label: string;
	readonly description: string;
	/** The answer length cap. It bounds the cost estimate, so it bounds overshoot of a budget. */
	readonly maxOutputTokens: number;
	readonly reasoning?: ReasoningEffort;
}

export const tasks: Readonly<Record<KnownTask, TaskProfile>> = {
	reply: {
		label: 'Chat reply',
		description: 'Answering the owner in conversation. Fast and cheap matters most.',
		maxOutputTokens: 1_024
	},
	plan: {
		label: 'Plan and use tools',
		description: 'Deciding what to do next and which tools to call.',
		maxOutputTokens: 4_096
	},
	summarise: {
		label: 'Summarise',
		description: 'Condensing a thread, an inbox, or a document.',
		maxOutputTokens: 1_024
	},
	classify: {
		label: 'Classify',
		description: 'Sorting, tagging, and yes-or-no judgements.',
		maxOutputTokens: 256
	},
	reason: {
		label: 'Hard reasoning',
		description: 'The occasional problem worth the most capable model.',
		maxOutputTokens: 8_192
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
		reasoning: 'none'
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
