<script lang="ts">
	import { AppShell } from '$lib/modules/workspace/client';
	import type { LayoutData } from './$types';
	import type { Snippet } from 'svelte';

	let { data, children }: { data: LayoutData; children: Snippet } = $props();
</script>

<AppShell user={data.user}>{@render children()}</AppShell>
