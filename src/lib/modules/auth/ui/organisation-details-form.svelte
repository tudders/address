<script lang="ts">
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { Building2 } from '@lucide/svelte';
	import {
		organisationNameMaxLength,
		organisationSlugMaxLength,
		toOrganisationSlug
	} from '../domain/organisation-details';
	import type { OrganisationProfile } from '../ports/organisation-profile';

	let { organisation, editable }: { organisation: OrganisationProfile; editable: boolean } =
		$props();

	// Seeded once from the prop, deliberately. Re-seeding these in an `$effect` looks like the
	// obvious way to show what the server actually stored, and it is a trap: any invalidation that
	// re-runs the load hands over a new `organisation` object, the effect fires, and it overwrites
	// whatever the person was in the middle of typing. Caught in the browser — a conflicting slug
	// was silently reverted to the saved one and submitted back unchanged, so the request that was
	// supposed to be refused succeeded instead.
	//
	// Re-seeding on a genuine change is the caller's job: the page keys this component on the saved
	// values, so it remounts when they change and stays put when they do not.
	// svelte-ignore state_referenced_locally
	let name = $state(organisation.name);
	// svelte-ignore state_referenced_locally
	let slug = $state(organisation.slug);
	// True only until the slug is typed in directly. Deriving it from the name is what a new
	// organisation already does, so the field keeps doing it until someone says otherwise.
	// svelte-ignore state_referenced_locally
	let slugFollowsName = $state(organisation.slug === toOrganisationSlug(organisation.name));

	// The same normalisation the server will apply, shown before submitting rather than after — the
	// server stays the authority, this only removes the surprise.
	const preview = $derived(toOrganisationSlug(slug || name));

	function onNameInput() {
		if (slugFollowsName) slug = toOrganisationSlug(name);
	}
</script>

<Card>
	<CardHeader>
		<div class="flex items-start gap-3">
			<div class="rounded-lg bg-primary/10 p-2 text-primary">
				<Building2 class="size-5" aria-hidden="true" />
			</div>
			<div>
				<CardTitle>Organisation details</CardTitle>
				<CardDescription>
					What this organisation is called, and the short name it goes by in URLs.
				</CardDescription>
			</div>
		</div>
	</CardHeader>
	<CardContent>
		<SubmitForm action="?/saveDetails" class="space-y-4">
			<div class="grid gap-4 sm:grid-cols-2">
				<div class="space-y-2">
					<Label for="organisation-name">Name</Label>
					<Input
						id="organisation-name"
						name="name"
						bind:value={name}
						oninput={onNameInput}
						maxlength={organisationNameMaxLength}
						required
						disabled={!editable}
						autocomplete="organization"
					/>
				</div>
				<div class="space-y-2">
					<Label for="organisation-slug">URL name</Label>
					<Input
						id="organisation-slug"
						name="slug"
						bind:value={slug}
						oninput={() => (slugFollowsName = false)}
						maxlength={organisationSlugMaxLength}
						disabled={!editable}
						aria-describedby="organisation-slug-help"
					/>
					<p id="organisation-slug-help" class="text-xs text-muted-foreground">
						{#if preview}
							Saved as <code class="font-mono">{preview}</code>. Must be unique.
						{:else}
							Use at least one letter or number.
						{/if}
					</p>
				</div>
			</div>

			{#if editable}
				<SubmitButton>Save details</SubmitButton>
			{:else}
				<p class="text-sm text-muted-foreground">
					Only an organisation admin can change these details.
				</p>
			{/if}
		</SubmitForm>
	</CardContent>
</Card>
