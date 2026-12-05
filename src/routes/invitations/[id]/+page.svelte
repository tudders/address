<script lang="ts">
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>Invitation</title>
</svelte:head>

<div class="mx-auto flex min-h-screen max-w-lg items-center p-6">
	<Card class="w-full">
		<CardHeader>
			<CardTitle>You have been invited</CardTitle>
			<CardDescription>
				{#if data.invitation}
					Join {data.invitation.organisationName} as {data.invitation.role}.
				{:else}
					{data.problem}
				{/if}
			</CardDescription>
		</CardHeader>
		{#if data.invitation}
			<CardContent class="flex flex-wrap items-center gap-3">
				<SubmitForm action="?/accept">
					<SubmitButton>Accept invitation</SubmitButton>
				</SubmitForm>
				<!-- The way out. Declining is what stops a pending invitation redirecting the user back
				     here every time they open the app. -->
				<SubmitForm action="?/decline">
					<SubmitButton variant="ghost">Decline</SubmitButton>
				</SubmitForm>
			</CardContent>
		{/if}
	</Card>
</div>
