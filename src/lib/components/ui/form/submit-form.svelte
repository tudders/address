<!--
	A POST form that knows when it is in flight.

	SvelteKit has no built-in pending state for a form action, so something has to track it. This is
	that something, in one place instead of once per form: it owns the `use:enhance` the rendering
	rules already required, and publishes in-flight state for `SubmitButton` to disable itself on.
-->
<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import type { Snippet } from 'svelte';
	import type { HTMLFormAttributes } from 'svelte/elements';
	import { setSubmitState } from './submit-context';

	type Props = Omit<HTMLFormAttributes, 'method' | 'children'> & {
		/**
		 * The action hands off to a third-party origin — Stripe Checkout, an OAuth authorize URL — so
		 * the browser has to leave the app. `use:enhance` actively breaks that: `applyAction` routes
		 * the redirect through `goto`, which refuses external URLs. The form stays a real document
		 * POST; the button still reports progress, because leaving is the slowest thing a submit here
		 * ever does.
		 */
		external?: boolean;
		/** Composed with, not replacing, the pending tracking. Same signature as `use:enhance`. */
		submit?: SubmitFunction;
		children: Snippet;
	};

	let { external = false, submit, children, ...rest }: Props = $props();

	let submitting = $state(false);
	setSubmitState({
		get submitting() {
			return submitting;
		}
	});

	const track: SubmitFunction = async (input) => {
		submitting = true;
		const callerCallback = await submit?.(input);

		return async (options) => {
			try {
				// `update()` is what the default `use:enhance` does — apply the result, reset the form,
				// follow a redirect. Skipped only when the caller supplied its own callback, whose whole
				// purpose is to decide that for itself.
				if (callerCallback) await callerCallback(options);
				else await options.update();
			} finally {
				submitting = false;
			}
		};
	};
</script>

{#if external}
	<!-- Never cleared: the document is on its way out and the button should stay dead until it goes. -->
	<form method="POST" data-external-handoff onsubmit={() => (submitting = true)} {...rest}>
		{@render children()}
	</form>
{:else}
	<form method="POST" use:enhance={track} {...rest}>
		{@render children()}
	</form>
{/if}
