<script lang="ts">
	import { SettingsShell } from '$lib/modules/workspace/client';
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();
</script>

<SettingsShell>{@render children()}</SettingsShell>
