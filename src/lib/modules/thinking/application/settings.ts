import type { LedgerScope } from '../domain/agent';
import { InvalidSettingsError, LedgerUnavailableError } from '../domain/errors';
import type { ModelId, ModelProfile } from '../domain/model';
import {
	chainFor,
	checkSettings,
	type AgentKey,
	type StoredSettings,
	type ThinkingSettings
} from '../domain/routing';
import type { KeyOption } from '../ports/key-catalogue';
import { taskKinds, tasks, type TaskKind } from '../domain/task';
import type { ThinkingDependencies } from './dependencies';

export interface RouteView {
	readonly task: TaskKind;
	readonly label: string;
	readonly description: string;
	/** The models that will be tried, in order, after the agent's overrides are applied. */
	readonly models: readonly ModelId[];
	readonly recommended: readonly ModelId[];
	/** Whether the agent's owner chose this route rather than taking the recommendation. */
	readonly overridden: boolean;
}

export interface SettingsView {
	readonly agent: string;
	readonly settings: StoredSettings;
	readonly routes: readonly RouteView[];
	/** Every model the owner can choose, with its price. Only the gateway's host's models. */
	readonly models: readonly ModelProfile[];
	readonly pricedOn: string;
	/** Whether the agent has a key of its own to think on. */
	readonly keyConnected: boolean;
	/** The keys its owner can choose from: the organisation's active connections for this host. */
	readonly keys: readonly KeyOption[];
}

/** An agent's settings as its owner sees them: every task, with what it will actually use. */
export async function viewSettings(
	deps: ThinkingDependencies,
	scope: LedgerScope
): Promise<SettingsView> {
	const [settings, keys] = await Promise.all([
		deps.settings.read(scope).catch(() => {
			throw new LedgerUnavailableError();
		}),
		deps.keys.list(scope.organizationId).catch((): readonly KeyOption[] => [])
	]);
	const keyConnected = settings.key !== null;
	const recommended = deps.catalogue.recommended();
	const custom = settings.routes.map((route) => route.task).filter((task) => !(task in tasks));

	return {
		agent: scope.agent.id,
		settings,
		keyConnected,
		keys,
		pricedOn: deps.catalogue.pricedOn,
		models: deps.catalogue.list().filter((model) => model.host === deps.gateway.host),
		routes: [...taskKinds, ...custom].map((task) => {
			const known = task in tasks ? tasks[task as keyof typeof tasks] : undefined;
			return {
				task,
				label: known?.label ?? task,
				description: known?.description ?? 'A task kind this agent routes itself.',
				models: chainFor(recommended, settings, task),
				recommended: recommended[task] ?? recommended.reply ?? [],
				overridden: settings.routes.some((route) => route.task === task)
			};
		})
	};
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

/** Replaces the agent's overrides. A route equal to the recommendation is stored as none. */
export async function changeSettings(
	deps: ThinkingDependencies,
	input: ChangeSettingsInput
): Promise<StoredSettings> {
	const recommended = deps.catalogue.recommended();
	const knows = (id: ModelId) => deps.catalogue.find(id)?.host === deps.gateway.host;
	const checked = checkSettings(input.settings, knows);
	if (!checked.ok) throw new InvalidSettingsError(checked.problem);

	// Storing a copy of the recommendation would freeze it: when the recommendation improves, this
	// agent would not follow. Only real differences are kept.
	const same = (a: readonly ModelId[], b: readonly ModelId[] | undefined) =>
		b !== undefined && a.length === b.length && a.every((id, index) => id === b[index]);
	const settings: ThinkingSettings = {
		...checked.value,
		routes: checked.value.routes.filter((route) => !same(route.models, recommended[route.task]))
	};

	// Sealed once, here, on an owner's save, so no model call ever has to look the key up.
	let key: AgentKey | null | undefined;
	if (input.connectionId === null) key = null;
	else if (input.connectionId !== undefined) {
		key = await deps.keys.seal(input.scope.organizationId, input.connectionId);
		if (!key) throw new InvalidSettingsError('That key is not an active connection here.');
	}

	try {
		return await deps.settings.write(input.scope, {
			settings,
			...(key === undefined ? {} : { key }),
			actor: input.actor,
			at: deps.now()
		});
	} catch {
		throw new LedgerUnavailableError();
	}
}
