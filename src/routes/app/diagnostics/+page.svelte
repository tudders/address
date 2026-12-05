<script lang="ts">
	import { DatabaseTables, StorageDiagnostics } from '$lib/modules/diagnostics/client';
	import { canExecute, OperationRunner } from '$lib/modules/integrations/client';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const runnable = $derived(data.connections.filter((connection) => canExecute(connection)));

	// The two halves of this page keep their own messages: a storage probe result must not surface
	// under the operation runner, and vice versa.
	const report = $derived(form && 'report' in form ? form.report : null);
	const runnerSuccess = $derived(form && 'runnerSuccess' in form ? form.runnerSuccess : null);
	const runnerMessage = $derived(form && 'runnerMessage' in form ? form.runnerMessage : null);
	const probeForm = $derived(
		form && ('success' in form || 'message' in form || 'inspected' in form) ? form : null
	);
</script>

<svelte:head><title>Diagnostics</title></svelte:head>

<div class="space-y-8">
	<StorageDiagnostics
		inventory={data.inventory}
		bindingsAvailable={data.bindingsAvailable}
		form={probeForm}
	/>

	<DatabaseTables tables={data.tables} />

	<OperationRunner
		connections={runnable}
		operations={data.operations}
		{report}
		message={runnerSuccess ?? runnerMessage}
		messageFailed={Boolean(runnerMessage)}
		disabled={!data.bindingsAvailable}
	/>
</div>
