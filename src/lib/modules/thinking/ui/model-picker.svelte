<!--
	A picker over the key's model list (models stage 1): search by name or maker, grouped economy,
	standard, flagship, each with its badges and price, and a detail view with everything the provider
	says about a model. Choosing adds the model to the end of the task's route.
-->
<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import * as Sheet from '$lib/components/ui/sheet';
	import { ArrowLeft, Check, Info, Plus, Search } from '@lucide/svelte';
	import type { ModelId, ModelProfile } from '../domain/model';
	import ModelBadges from './model-badges.svelte';
	import ModelDetail from './model-detail.svelte';
	import { byTier, matches, priceLine, tierHints, tierLabels } from './model-format';

	let {
		open = $bindable(false),
		task,
		models,
		chosen,
		full,
		onChoose
	}: {
		open?: boolean;
		/** The task's label, for the title. */
		task: string;
		models: readonly ModelProfile[];
		/** The task's route as it stands, so a model already in it is marked. */
		chosen: readonly ModelId[];
		/** Whether the route already holds as many models as a route may. */
		full: boolean;
		onChoose: (id: ModelId) => void;
	} = $props();

	let query = $state('');
	let detail = $state<ModelProfile | null>(null);

	const groups = $derived(byTier(models.filter((model) => matches(model, query))));
	const shown = $derived(groups.reduce((sum, group) => sum + group.models.length, 0));

	function choose(id: ModelId) {
		onChoose(id);
		detail = null;
		open = false;
	}

	// Each opening starts at the list, with the last search kept.
	$effect(() => {
		if (!open) detail = null;
	});
</script>

{#snippet chooseButton(model: ModelProfile)}
	{#if chosen.includes(model.id)}
		<Button size="sm" variant="ghost" disabled aria-label="{model.name} is in this route">
			<Check aria-hidden="true" /> In route
		</Button>
	{:else}
		<Button
			size="sm"
			variant="outline"
			disabled={full}
			onclick={() => choose(model.id)}
			aria-label="Add {model.name}"
			data-testid="choose-model"
		>
			<Plus aria-hidden="true" /> Add
		</Button>
	{/if}
{/snippet}

<Sheet.Root bind:open>
	<Sheet.Content
		side="right"
		class="data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
		data-testid="model-picker"
	>
		<Sheet.Header class="pr-12">
			<Sheet.Title>{detail ? detail.name : `Add a model: ${task}`}</Sheet.Title>
			<Sheet.Description>
				{#if detail}
					Everything the provider says about this model.
				{:else if full}
					This route is full. Remove a model before adding another.
				{:else}
					From your key's provider. Prices are per million tokens.
				{/if}
			</Sheet.Description>
		</Sheet.Header>

		<div class="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
			{#if detail}
				{@const model = detail}
				<div class="mb-4 flex flex-wrap items-center justify-between gap-2">
					<Button size="sm" variant="ghost" onclick={() => (detail = null)}>
						<ArrowLeft aria-hidden="true" /> All models
					</Button>
					{@render chooseButton(model)}
				</div>
				<ModelDetail {model} />
			{:else}
				<div class="relative mb-4">
					<Search
						class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
						aria-hidden="true"
					/>
					<Input
						type="search"
						bind:value={query}
						placeholder="Search by name or maker"
						aria-label="Search models by name or maker"
						class="pl-9"
						data-testid="model-search"
					/>
				</div>
				<p class="sr-only" role="status">{shown} models shown</p>
				{#if shown === 0}
					<p class="text-sm text-muted-foreground">
						No model's name or maker contains “{query}”.
					</p>
				{/if}
				{#each groups as group (group.tier)}
					<section class="mb-5" aria-labelledby="tier-{group.tier}" data-tier={group.tier}>
						<h3 id="tier-{group.tier}" class="mb-2 text-sm font-medium">
							{tierLabels[group.tier]}
							<span class="font-normal text-muted-foreground">· {tierHints[group.tier]}</span>
						</h3>
						<ul class="divide-y rounded-lg border">
							{#each group.models as model (model.id)}
								<li class="grid gap-2 p-3" data-testid="model-option" data-model={model.id}>
									<div class="flex items-start justify-between gap-3">
										<div class="min-w-0">
											<p class="font-medium">{model.name}</p>
											<p class="text-xs text-muted-foreground">
												{model.maker} · {priceLine(model)}
											</p>
										</div>
										<div class="flex shrink-0 gap-1">
											<Button
												size="icon-sm"
												variant="ghost"
												onclick={() => (detail = model)}
												aria-label="About {model.name}"
											>
												<Info aria-hidden="true" />
											</Button>
											{@render chooseButton(model)}
										</div>
									</div>
									<ModelBadges {model} />
								</li>
							{/each}
						</ul>
					</section>
				{/each}
			{/if}
		</div>
	</Sheet.Content>
</Sheet.Root>
