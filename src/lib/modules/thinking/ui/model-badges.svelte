<script lang="ts">
	import { Badge } from '$lib/components/ui/badge';
	import type { ModelProfile } from '../domain/model';
	import { badgesOf, retiring } from './model-format';

	let { model }: { model: ModelProfile } = $props();

	const badges = $derived(badgesOf(model));
	const retires = $derived(retiring(model));
</script>

<span class="flex flex-wrap gap-1" data-testid="model-badges">
	{#each badges as badge (badge.key)}
		<Badge
			variant={badge.key === 'free' ? 'default' : 'outline'}
			data-badge={badge.key}
			class="font-normal">{badge.label}</Badge
		>
	{/each}
	{#if retires}
		<Badge variant="destructive" data-badge="retires" class="font-normal">retires {retires}</Badge>
	{/if}
</span>
