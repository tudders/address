<!--
	One task's route: the models it tries, in order. The first is the choice; the rest answer when it
	is down or today's budget can't cover it. Until the owner chooses, the route is the default the
	app proposes from the key's model list, and says so.
-->
<script lang="ts">
	import { Badge } from '$lib/components/ui/badge';
	import { Button } from '$lib/components/ui/button';
	import { ArrowDown, ArrowUp, Plus, RotateCcw, X } from '@lucide/svelte';
	import { untrack } from 'svelte';
	import type { ModelId, ModelProfile } from '../domain/model';
	import { routingRules } from '../domain/routing';
	import ModelBadges from './model-badges.svelte';
	import { priceLine } from './model-format';
	import ModelPicker from './model-picker.svelte';

	let {
		task,
		label,
		description,
		defaults,
		stored,
		models,
		canChange
	}: {
		task: string;
		label: string;
		description: string;
		/** The route the app proposes from the list, used until the owner chooses. */
		defaults: readonly ModelId[];
		/** The owner's own route for this task, or null when they never chose one. */
		stored: readonly ModelId[] | null;
		/** The key's model list. Empty when there is no key or its list can't be read. */
		models: readonly ModelProfile[];
		canChange: boolean;
	} = $props();

	// The owner's edits, until saved. Null is the default, which follows the list as it changes.
	let chosen = $state<ModelId[] | null>(untrack(() => (stored ? [...stored] : null)));
	let picking = $state(false);

	const byId = $derived(new Map(models.map((model) => [model.id, model])));
	const route = $derived(chosen ?? [...defaults]);
	const full = $derived(route.length >= routingRules.maxModelsPerRoute);

	/** A route emptied of every model goes back to the default: a task always has one. */
	function edit(change: (models: ModelId[]) => ModelId[]) {
		const next = change([...route]);
		chosen = next.length > 0 ? next : null;
	}
	const move = (index: number, by: -1 | 1) =>
		edit((models) => {
			[models[index], models[index + by]] = [models[index + by], models[index]];
			return models;
		});
	const remove = (index: number) => edit((models) => models.filter((_, at) => at !== index));
	const add = (id: ModelId) => edit((models) => [...models, id]);
</script>

<div class="grid gap-2 sm:grid-cols-[14rem_1fr] sm:items-start sm:gap-4" data-route={task}>
	<div>
		<p class="text-sm font-medium" id="route-label-{task}">{label}</p>
		<p class="text-xs text-muted-foreground">{description}</p>
	</div>
	<div class="grid gap-2">
		<!-- Empty means the default. Comma-separated ids otherwise; ids never hold a comma. -->
		<input type="hidden" name="route-{task}" value={chosen ? chosen.join(',') : ''} />
		<div class="flex flex-wrap items-center gap-2">
			{#if chosen === null}
				<Badge variant="secondary" data-testid="route-default-{task}">default</Badge>
			{:else}
				<Badge variant="outline" data-testid="route-chosen-{task}">chosen here</Badge>
			{/if}
		</div>
		{#if route.length === 0}
			<p class="text-sm text-muted-foreground">
				{models.length === 0
					? 'No models until the key’s list can be read.'
					: 'No model on this key has what this task needs.'}
			</p>
		{:else}
			<ol
				class="divide-y rounded-lg border"
				aria-labelledby="route-label-{task}"
				data-testid="route-{task}"
			>
				{#each route as id, index (id)}
					{@const model = byId.get(id)}
					<li class="flex items-start gap-3 p-3" data-model={id}>
						<span class="w-5 shrink-0 pt-0.5 text-xs text-muted-foreground">{index + 1}.</span>
						<div class="grid min-w-0 flex-1 gap-1">
							<p class="text-sm font-medium break-words">{model?.name ?? id}</p>
							{#if model}
								<p class="text-xs text-muted-foreground">{model.maker} · {priceLine(model)}</p>
								<ModelBadges {model} />
							{:else if models.length > 0}
								<p>
									<Badge variant="destructive" data-badge="unlisted" class="font-normal">
										not offered by this provider
									</Badge>
								</p>
							{/if}
						</div>
						{#if canChange}
							<div class="flex shrink-0 gap-0.5">
								<Button
									size="icon-sm"
									variant="ghost"
									disabled={index === 0}
									onclick={() => move(index, -1)}
									aria-label="Move {model?.name ?? id} up"
								>
									<ArrowUp aria-hidden="true" />
								</Button>
								<Button
									size="icon-sm"
									variant="ghost"
									disabled={index === route.length - 1}
									onclick={() => move(index, 1)}
									aria-label="Move {model?.name ?? id} down"
								>
									<ArrowDown aria-hidden="true" />
								</Button>
								<Button
									size="icon-sm"
									variant="ghost"
									onclick={() => remove(index)}
									aria-label="Remove {model?.name ?? id}"
								>
									<X aria-hidden="true" />
								</Button>
							</div>
						{/if}
					</li>
				{/each}
			</ol>
		{/if}
		{#if canChange}
			<div class="flex flex-wrap gap-2">
				<Button
					size="sm"
					variant="outline"
					disabled={models.length === 0 || full}
					onclick={() => (picking = true)}
					data-testid="add-model-{task}"
				>
					<Plus aria-hidden="true" /> Add a model
				</Button>
				{#if chosen !== null}
					<Button size="sm" variant="ghost" onclick={() => (chosen = null)}>
						<RotateCcw aria-hidden="true" /> Use the default
					</Button>
				{/if}
			</div>
			<ModelPicker bind:open={picking} task={label} {models} chosen={route} {full} onChoose={add} />
		{/if}
	</div>
</div>
