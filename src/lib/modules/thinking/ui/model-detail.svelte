<!--
	Everything the provider says about one model (models stage 1, "A model, in full"): the app's terms
	first, then the provider's own entry as it came, so nothing the app does not yet model is hidden.
-->
<script lang="ts">
	import { tierOf, type ModelProfile } from '../domain/model';
	import ModelBadges from './model-badges.svelte';
	import { count, day, tierLabels, usd } from './model-format';

	let { model }: { model: ModelProfile } = $props();

	const yesNo = (value: boolean | undefined) =>
		value === undefined ? 'not given' : value ? 'yes' : 'no';

	const evidenceLabel = (figure: ModelProfile['evidence'][number]) =>
		[
			figure.name,
			figure.category ? ` (${figure.category})` : '',
			figure.rank !== undefined ? `, rank ${figure.rank}` : ''
		].join('');

	/** Token prices per million tokens, then the prices per request and per search. */
	const prices = $derived(
		[
			['Input', model.pricing.input, 'per million tokens'],
			['Output', model.pricing.output, 'per million tokens'],
			['Cached input', model.pricing.cachedInput, 'per million tokens'],
			['Cache write', model.pricing.cacheWrite, 'per million tokens'],
			['Cache write (1 hour)', model.otherPrices.cacheWrite1h, 'per million tokens'],
			['Reasoning', model.otherPrices.reasoning, 'per million tokens'],
			['Audio in', model.otherPrices.audioIn, 'per million tokens'],
			['Audio out', model.otherPrices.audioOut, 'per million tokens'],
			['Image in', model.otherPrices.imageIn, 'per million tokens'],
			['Image out', model.otherPrices.imageOut, 'per million tokens'],
			['Per request', model.otherPrices.perRequest, 'each'],
			['Per search', model.otherPrices.perSearch, 'each']
		].filter((row): row is [string, number, string] => typeof row[1] === 'number')
	);
	const reasoning = $derived.by(() => {
		const { supported, mandatory, efforts, defaultEffort, returnsText } = model.reasoning;
		if (!supported) return 'no';
		return [
			mandatory ? 'always reasons (cannot be turned off)' : 'yes',
			efforts?.length ? `efforts it accepts: ${efforts.join(', ')}` : 'efforts not given',
			defaultEffort ? `default: ${defaultEffort}` : null,
			`returns its reasoning: ${yesNo(returnsText)}`
		]
			.filter(Boolean)
			.join('; ');
	});
	const longContext = $derived(model.pricing.longContext);
	const limits = $derived(Object.entries(model.perRequestLimits ?? {}));
	const source = $derived(
		model.source === undefined ? null : JSON.stringify(model.source, null, 2)
	);
</script>

<div class="grid gap-5 text-sm" data-testid="model-detail">
	<div class="space-y-2">
		<p class="text-xs text-muted-foreground">
			{model.maker} · {tierLabels[tierOf(model)]} ·
			<code class="break-all">{model.id}</code>
			{#if model.version && model.version !== model.id}
				(version <code class="break-all">{model.version}</code>)
			{/if}
		</p>
		<ModelBadges {model} />
		{#if model.description}
			<p class="leading-relaxed text-muted-foreground" data-testid="model-description">
				{model.description}
			</p>
		{/if}
	</div>

	<section class="space-y-2" aria-labelledby="detail-about">
		<h3 id="detail-about" class="font-medium">About</h3>
		<dl class="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1">
			<dt class="text-muted-foreground">Released</dt>
			<dd>{model.released ? day(model.released) : 'not given'}</dd>
			<dt class="text-muted-foreground">Retires</dt>
			<dd>{model.retires ? day(model.retires) : 'not announced'}</dd>
			<dt class="text-muted-foreground">Knowledge cut-off</dt>
			<dd>{model.knowledgeCutoff ? day(model.knowledgeCutoff) : 'not given'}</dd>
			<dt class="text-muted-foreground">Open weights</dt>
			<dd>{yesNo(model.openWeights)}</dd>
			<dt class="text-muted-foreground">Moderated</dt>
			<dd>{yesNo(model.moderated)}</dd>
		</dl>
	</section>

	<section class="space-y-2" aria-labelledby="detail-limits">
		<h3 id="detail-limits" class="font-medium">Limits</h3>
		<dl class="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1">
			<dt class="text-muted-foreground">Context window</dt>
			<dd>{count(model.contextWindow)} tokens</dd>
			<dt class="text-muted-foreground">Largest answer</dt>
			<dd>{count(model.maxOutputTokens)} tokens</dd>
			{#each limits as [name, value] (name)}
				<dt class="text-muted-foreground">Per request: {name}</dt>
				<dd>{count(value)}</dd>
			{/each}
		</dl>
	</section>

	<section class="space-y-2" aria-labelledby="detail-does">
		<h3 id="detail-does" class="font-medium">What it does</h3>
		<dl class="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1">
			<dt class="text-muted-foreground">Takes in</dt>
			<dd>{model.modalities.input.join(', ') || 'not given'}</dd>
			<dt class="text-muted-foreground">Gives out</dt>
			<dd>{model.modalities.output.join(', ') || 'not given'}</dd>
			<dt class="text-muted-foreground">Tools</dt>
			<dd>
				{#if model.tools.supported}
					yes; can be required: {yesNo(model.tools.forced)}; several at once: {yesNo(
						model.tools.parallel
					)}; strict schemas: {yesNo(model.tools.strict)}
				{:else}
					no
				{/if}
			</dd>
			<dt class="text-muted-foreground">Web search</dt>
			<dd>
				{#if model.search.supported}
					yes{model.otherPrices.perSearch !== undefined
						? `, ${usd(model.otherPrices.perSearch)} a search`
						: ''}; options: {yesNo(model.search.options)}
				{:else}
					no
				{/if}
			</dd>
			<dt class="text-muted-foreground">Reasoning</dt>
			<dd data-testid="detail-reasoning">{reasoning}</dd>
			<dt class="text-muted-foreground">Structured answers</dt>
			<dd>
				to a schema: {yesNo(model.structure.schema)}; JSON: {yesNo(model.structure.json)}
			</dd>
			<dt class="text-muted-foreground">Sampling</dt>
			<dd>{model.sampling.length > 0 ? model.sampling.join(', ') : 'none given'}</dd>
		</dl>
	</section>

	<section class="space-y-2" aria-labelledby="detail-prices">
		<h3 id="detail-prices" class="font-medium">Prices</h3>
		<dl class="grid grid-cols-[9rem_1fr] gap-x-3 gap-y-1" data-testid="detail-prices">
			{#each prices as [label, micro, unit] (label)}
				<dt class="text-muted-foreground">{label}</dt>
				<dd>{usd(micro)} {unit}</dd>
			{/each}
		</dl>
		{#if longContext}
			<p class="text-muted-foreground">
				Above {count(longContext.aboveInputTokens)} prompt tokens, every token costs more:
				{usd(longContext.input)} in, {usd(longContext.output)} out, {usd(longContext.cachedInput)}
				cached, {usd(longContext.cacheWrite)} cache write, per million tokens.
			</p>
		{/if}
	</section>

	<section class="space-y-2" aria-labelledby="detail-evidence">
		<h3 id="detail-evidence" class="font-medium">Published evidence</h3>
		{#if model.evidence.length === 0}
			<p class="text-muted-foreground">The provider publishes no benchmarks for this model.</p>
		{:else}
			<ul class="grid gap-1" data-testid="detail-evidence">
				{#each model.evidence as figure, index (index)}
					<li class="flex flex-wrap items-baseline gap-x-2">
						<span class="font-medium">{figure.value}</span>
						<span>{evidenceLabel(figure)}</span>
						<span class="text-xs text-muted-foreground">
							{figure.source}{figure.general ? ' · overall quality' : ''}
						</span>
					</li>
				{/each}
			</ul>
		{/if}
	</section>

	{#if source}
		<details class="rounded-lg border p-3">
			<summary class="cursor-pointer font-medium">The provider's original entry</summary>
			<pre
				class="mt-2 max-h-96 overflow-auto text-xs whitespace-pre-wrap break-all"
				data-testid="model-source">{source}</pre>
		</details>
	{/if}
</div>
