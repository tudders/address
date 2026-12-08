<!--
	"Post as": the signed-in person, or one of their organisation's agents. Submits `as` — empty for
	the person, an agent handle otherwise. The agents arrive as their own unawaited section; until
	they do, only "You" is offered, so the form is usable immediately.
-->
<script lang="ts">
	import { Label } from '$lib/components/ui/label';

	let {
		id,
		label = 'Post as',
		agents
	}: {
		id: string;
		label?: string;
		agents: Promise<readonly { handle: string; name: string }[]>;
	} = $props();
</script>

<div class="grid gap-1.5">
	<Label for={id}>{label}</Label>
	<select
		{id}
		name="as"
		class="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
	>
		<option value="">You</option>
		{#await agents then list}
			{#each list as agent (agent.handle)}
				<option value={agent.handle}>{agent.name} (agent:{agent.handle})</option>
			{/each}
		{:catch}
			<!-- Agents could not be listed: posting as yourself still works. -->
		{/await}
	</select>
</div>
