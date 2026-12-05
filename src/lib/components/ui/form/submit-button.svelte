<!--
	The submit button for a `SubmitForm`: disabled and spinning while the form is in flight, without
	the call site having to remember either.
-->
<script lang="ts">
	import { Button, type ButtonProps } from '$lib/components/ui/button';
	import { getSubmitState } from './submit-context';

	// `type` and `loading` are what this component exists to decide; accepting either from the caller
	// would let a submit button opt out of the guarantee. `disabled` stays, because a form can be
	// unsubmittable for its own reasons. `href` goes, because a link is not a submit.
	let { children, ...rest }: Omit<ButtonProps, 'type' | 'loading' | 'href'> = $props();

	const form = getSubmitState();
</script>

<Button {...rest} type="submit" loading={form.submitting}>
	{@render children?.()}
</Button>
