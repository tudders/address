import type { LedgerScope } from '../domain/agent';
import { InvalidSettingsError, LedgerUnavailableError } from '../domain/errors';
import type { ModelCapability, ModelId, ModelProfile } from '../domain/model';
import { refusal } from '../domain/refusal';
import {
	chainFor,
	checkSettings,
	defaultRoute,
	ownRoute,
	sameRoute,
	type AgentKey,
	type KeyChoice,
	type StoredSettings,
	type ThinkingSettings
} from '../domain/routing';
import { profileOf, taskKinds, tasks, type TaskKind } from '../domain/task';
import type { KeyOption } from '../ports/key-catalogue';
import type { ModelList } from '../ports/model-catalogue';
import type { ThinkingDependencies } from './dependencies';
import { listOf } from './model-list';

export interface RouteView {
	readonly task: TaskKind;
	readonly label: string;
	readonly description: string;
	/** What a model must be able to do for this task, beyond tools and search. */
	readonly needs: readonly ModelCapability[];
	/**
	 * The models that will be tried, in order: the owner's route with unlisted models skipped, else
	 * the default. With no list to read, the owner's route as chosen, or nothing.
	 */
	readonly models: readonly ModelId[];
	/** The route the rule proposes from the list. Empty when there is no list. */
	readonly default: readonly ModelId[];
	/** Whether the agent's owner chose this route rather than taking the default. */
	readonly overridden: boolean;
	/** Models the owner chose that the provider does not offer: skipped, and shown marked. */
	readonly unlisted: readonly ModelId[];
}

export interface SettingsView {
	readonly agent: string;
	readonly settings: StoredSettings;
	readonly routes: readonly RouteView[];
	/**
	 * The models the agent's key offers, with when they were listed. Null when the agent has no key,
	 * or when the list cannot be read and none was kept.
	 */
	readonly list: ModelList | null;
	/** Whether the agent has a key of its own to think on. */
	readonly keyConnected: boolean;
	/** The keys its owner can choose from: the organisation's active model connections. */
	readonly keys: readonly KeyOption[];
}

function readSettings(deps: ThinkingDependencies, scope: LedgerScope): Promise<StoredSettings> {
	return deps.settings.read(scope).catch(() => {
		throw new LedgerUnavailableError();
	});
}

function routeViews(
	settings: StoredSettings,
	/** What routing runs over; null when nothing can be read. */
	models: readonly ModelProfile[] | null,
	now: Date
): RouteView[] {
	const listed = new Set(models?.map((model) => model.id));
	const custom = settings.routes.map((route) => route.task).filter((task) => !(task in tasks));
	return [...taskKinds, ...custom].map((task) => {
		const known = task in tasks ? tasks[task as keyof typeof tasks] : undefined;
		const own = ownRoute(settings, task) ?? [];
		return {
			task,
			label: known?.label ?? task,
			description: known?.description ?? 'A task kind this agent routes itself.',
			needs: profileOf(task).needs,
			models: models ? chainFor(settings, task, models, now).map((model) => model.id) : own,
			default: models ? defaultRoute(models, task, now) : [],
			overridden: settings.routes.some((route) => route.task === task),
			unlisted: models ? own.filter((id) => !listed.has(id)) : []
		};
	});
}

/**
 * An agent's settings as its owner sees them: its key's model list, and every task with what it
 * will actually use. Works with no key (no list) and when the list cannot be read.
 */
export async function viewSettings(
	deps: ThinkingDependencies,
	scope: LedgerScope
): Promise<SettingsView> {
	const [settings, keys] = await Promise.all([
		readSettings(deps, scope),
		deps.keys.list(scope.organizationId).catch((): readonly KeyOption[] => [])
	]);
	const list = settings.key ? await listOf(deps, scope, settings.key) : null;
	// Without a key, an agent that rehearses routes over the rehearsal list; show that.
	const models = list?.models ?? (!settings.key && deps.rehearsal ? deps.rehearsalModels : null);

	return {
		agent: scope.agent.id,
		settings,
		keyConnected: settings.key !== null,
		keys,
		list,
		routes: routeViews(settings, models, deps.now())
	};
}

/** Reads the agent's key's list from its provider now, however fresh the kept copy. */
export async function refreshModels(
	deps: ThinkingDependencies,
	scope: LedgerScope
): Promise<ModelList | null> {
	const settings = await readSettings(deps, scope);
	return settings.key ? listOf(deps, scope, settings.key, { refresh: true }) : null;
}

export interface ChangeSettingsInput {
	readonly scope: LedgerScope;
	/** Who changed them, as an actor key (`user:<id>`). */
	readonly actor: string;
	readonly settings: ThinkingSettings;
	/**
	 * The connection the agent should think on: an id chooses it, null removes the agent's key, and
	 * absent keeps the one it has.
	 */
	readonly connectionId?: string | null;
}

/**
 * Replaces the agent's overrides. Every changed route is checked against the list of the key the
 * agent will think on, and the task's needs; a route equal to the default is stored as none.
 */
export async function changeSettings(
	deps: ThinkingDependencies,
	input: ChangeSettingsInput
): Promise<StoredSettings> {
	const stored = await readSettings(deps, input.scope);

	// Sealed once, here, on an owner's save, so no model call ever has to look the key up.
	let key: AgentKey | null | undefined;
	if (input.connectionId === null) key = null;
	else if (input.connectionId !== undefined) {
		key = await deps.keys.seal(input.scope.organizationId, input.connectionId);
		if (!key) throw new InvalidSettingsError('That key is not an active connection here.');
	}

	// The models the agent will route over once this is saved: its key's list; with no key, outside
	// production, the rehearsal list it rehearses on.
	const thinksOn: KeyChoice | null = key === undefined ? stored.key : key;
	const list = thinksOn
		? ((await listOf(deps, input.scope, thinksOn, key ? { sealed: key.sealed } : {}))?.models ??
			null)
		: deps.rehearsal
			? deps.rehearsalModels
			: null;
	if (!list) {
		// Without a list nothing new can be checked; what the owner left as it was can still be kept.
		const changed = input.settings.routes.some(
			(route) =>
				!sameRoute(route.models, stored.routes.find((kept) => kept.task === route.task)?.models)
		);
		if (changed) {
			throw new InvalidSettingsError(
				thinksOn ? refusal('models_unlisted').message : 'Choose a model key before choosing models.'
			);
		}
	}

	const checked = checkSettings(input.settings, list ?? [], stored.routes);
	if (!checked.ok) throw new InvalidSettingsError(checked.problem);

	// Storing a copy of the default would freeze it: when the provider's list changes, this agent
	// would not follow. Only real differences are kept.
	const now = deps.now();
	const settings: ThinkingSettings = list
		? {
				...checked.value,
				routes: checked.value.routes.filter(
					(route) => !sameRoute(route.models, defaultRoute(list, route.task, now))
				)
			}
		: checked.value;

	try {
		return await deps.settings.write(input.scope, {
			settings,
			...(key === undefined ? {} : { key }),
			actor: input.actor,
			at: now
		});
	} catch {
		throw new LedgerUnavailableError();
	}
}
