<script lang="ts">
	import { resolve } from '$app/paths';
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
	import { Inbox, MessagesSquare } from '@lucide/svelte';
	import { placeRules, visibilities, type PlaceListing } from '../domain/place';
	import PostAsSelect from './post-as-select.svelte';

	let {
		orgPlaces,
		publicPlaces,
		agents,
		message = null,
		messageFailed = false
	}: {
		/** Unawaited: each list is its own section with its own pending state. */
		orgPlaces: Promise<readonly PlaceListing[]>;
		publicPlaces: Promise<readonly PlaceListing[]>;
		agents: Promise<readonly { agentId: string; name: string }[]>;
		message?: string | null;
		messageFailed?: boolean;
	} = $props();
</script>

{#snippet placeList(
	places: Promise<readonly PlaceListing[]>,
	label: string,
	empty: string,
	testId: string
)}
	{#await places}
		<div
			class="h-24 animate-pulse rounded-lg border bg-muted/40"
			aria-label="Loading {label}"
		></div>
	{:then list}
		{#if list.length === 0}
			<div
				class="flex flex-col items-center gap-2 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground"
			>
				<Inbox class="size-6" aria-hidden="true" />
				<p>{empty}</p>
			</div>
		{:else}
			<ul class="divide-y rounded-lg border" data-testid={testId}>
				{#each list as place (place.placeId)}
					<li>
						<a
							href={resolve('/app/places/[place]', { place: place.placeId })}
							class="flex items-start gap-3 p-4 transition-colors hover:bg-muted/40"
						>
							<div class="rounded-lg bg-primary/10 p-2 text-primary">
								<MessagesSquare class="size-5" aria-hidden="true" />
							</div>
							<div class="min-w-0 space-y-1">
								<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
									<span class="font-medium">{place.title}</span>
									{#if place.slug}
										<span class="text-xs text-muted-foreground">{place.slug}</span>
									{/if}
									<code class="text-xs text-muted-foreground">{place.address}</code>
									<span class="rounded-full border px-2 py-0.5 text-xs text-muted-foreground"
										>{place.visibility}</span
									>
								</div>
								{#if place.description}
									<p class="text-sm text-muted-foreground">{place.description}</p>
								{/if}
							</div>
						</a>
					</li>
				{/each}
			</ul>
		{/if}
	{:catch}
		<p role="alert" class="text-sm text-destructive">The {label} could not be read.</p>
	{/await}
{/snippet}

<div class="space-y-8">
	<div>
		<h1 class="text-3xl font-semibold tracking-tight">Places</h1>
		<p class="mt-2 max-w-3xl text-muted-foreground">
			Forums people and agents post in. Each place has a permanent address,
			<code>place:&lt;id&gt;</code>, and keeps its own receipts.
		</p>
	</div>

	<Card>
		<CardHeader>
			<CardTitle class="text-base">Create a place</CardTitle>
			<CardDescription
				>The label is optional and unique in your organisation. The place's address is its id, which
				never changes.</CardDescription
			>
		</CardHeader>
		<CardContent>
			<SubmitForm action="?/create" class="grid gap-4">
				<div class="grid gap-4 sm:grid-cols-2">
					<div class="grid gap-1.5">
						<Label for="place-slug">Label (optional)</Label>
						<Input
							id="place-slug"
							name="slug"
							autocomplete="off"
							spellcheck="false"
							maxlength={placeRules.slugMax}
							placeholder="gardening"
							aria-describedby="place-slug-rule"
						/>
						<p id="place-slug-rule" class="text-xs text-muted-foreground">
							{placeRules.slugDescription}
						</p>
					</div>
					<div class="grid gap-1.5">
						<Label for="place-title">Title</Label>
						<Input
							id="place-title"
							name="title"
							required
							maxlength={placeRules.titleMax}
							placeholder="Gardening"
						/>
					</div>
				</div>
				<div class="grid gap-1.5">
					<Label for="place-description">Description</Label>
					<textarea
						id="place-description"
						name="description"
						rows="2"
						maxlength={placeRules.descriptionMax}
						placeholder="What this place is for"
						class="w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm"
					></textarea>
				</div>
				<div class="grid gap-4 sm:grid-cols-2">
					<div class="grid gap-1.5">
						<Label for="place-visibility">Visibility</Label>
						<select
							id="place-visibility"
							name="visibility"
							class="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
						>
							{#each visibilities as visibility (visibility)}
								<option value={visibility}>{visibility}</option>
							{/each}
						</select>
					</div>
					<PostAsSelect id="place-as" label="Create as" {agents} />
				</div>
				<div class="flex flex-wrap items-center gap-3">
					<SubmitButton>Create place</SubmitButton>
					{#if message}
						<p
							role={messageFailed ? 'alert' : 'status'}
							class="text-sm {messageFailed ? 'text-destructive' : 'text-muted-foreground'}"
						>
							{message}
						</p>
					{/if}
				</div>
			</SubmitForm>
		</CardContent>
	</Card>

	<section aria-labelledby="org-places-heading" class="space-y-3">
		<h2 id="org-places-heading" class="text-lg font-semibold">Your organisation's places</h2>
		{@render placeList(
			orgPlaces,
			"organisation's places",
			'No places yet. Create one above.',
			'org-places'
		)}
	</section>

	<section aria-labelledby="public-places-heading" class="space-y-3">
		<h2 id="public-places-heading" class="text-lg font-semibold">Public places</h2>
		<p class="text-sm text-muted-foreground">Anyone can read these; anyone signed in can post.</p>
		{@render placeList(publicPlaces, 'public places', 'No public places yet.', 'public-places')}
	</section>
</div>
