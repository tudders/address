<script lang="ts">
	import { OrganisationAdmin, OrganisationDetailsForm } from '$lib/modules/auth/client';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	// Every action on this page reports through the same two keys, and the banner lives here rather
	// than inside one of the cards: a component in the middle of the page would announce a failure
	// below the form that caused it.
	const message = $derived(form && 'message' in form ? form.message : null);
	const problem = $derived(form && 'problem' in form ? form.problem : null);
</script>

<svelte:head><title>Organisation settings</title></svelte:head>

<div class="space-y-6">
	{#if message}
		<p class="rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">{message}</p>
	{/if}
	{#if problem}
		<p class="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm" role="alert">
			{problem}
		</p>
	{/if}

	{#if data.organisation}
		<!--
			Keyed on the stored values, so the form re-seeds when a save changes them — the server
			normalises the slug, and the field has to end up showing what was actually stored rather
			than what was typed. Keying on the values and not on the object matters: every invalidation
			produces a fresh object, and remounting on those would discard edits mid-keystroke.
		-->
		{#key `${data.organisation.name} ${data.organisation.slug}`}
			<OrganisationDetailsForm organisation={data.organisation} editable={data.canEditDetails} />
		{/key}
	{/if}

	<OrganisationAdmin
		members={data.members}
		invitations={data.invitations}
		currentUserId={data.currentUserId}
	/>
</div>
