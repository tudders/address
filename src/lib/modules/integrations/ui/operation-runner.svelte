<script lang="ts">
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import { Label } from '$lib/components/ui/label';
	import { invalidateAll } from '$app/navigation';
	import { CircleAlert, CircleCheck, Play, RefreshCw, Timer } from '@lucide/svelte';
	import { OperationRunner, type RunnerActionData } from './runner-state.svelte';
	import type { ConnectionSummary } from '../domain/connection';
	import type { OperationExecutionReport } from '../domain/execution-report';
	import type { AvailableOperation } from '../application/list-available-operations';

	let {
		connections,
		operations,
		report: submittedReport = null,
		message = null,
		messageFailed = false,
		disabled = false
	}: {
		/** Only connections that can actually run something belong here. */
		connections: readonly ConnectionSummary[];
		operations: readonly AvailableOperation[];
		/**
		 * The last execution as the *server* saw it. Only ever set when the form posted without
		 * JavaScript; an enhanced run keeps its result in the store and never navigates.
		 */
		report?: OperationExecutionReport | null;
		message?: string | null;
		messageFailed?: boolean;
		disabled?: boolean;
	} = $props();

	const runner = new OperationRunner();

	// Each field is what the operator picked, falling back to the last run and then to the first
	// available choice.
	const report = $derived(runner.report ?? submittedReport);
	const feedback = $derived(
		runner.feedback ?? (message ? { text: message, failed: messageFailed } : null)
	);

	const connectionId = $derived(
		runner.chosenConnection ?? report?.connectionId ?? connections[0]?.id ?? ''
	);
	const forConnection = $derived(
		operations.filter((operation) => operation.connectionId === connectionId)
	);
	// A connection change can strand an operation id belonging to the previous one, so a choice only
	// counts while the current connection still offers it.
	const operationId = $derived(
		[runner.chosenOperation, report?.operationId].find(
			(candidate) => candidate && forConnection.some((op) => op.operationId === candidate)
		) ??
			forConnection[0]?.operationId ??
			''
	);
	const input = $derived(runner.editedInput ?? report?.input ?? '');
	const selected = $derived(
		forConnection.find((operation) => operation.operationId === operationId)
	);

	/**
	 * Submits through the same server actions as the unenhanced form, but without navigating: the
	 * result goes into the store, and `invalidateAll` re-runs the page load so the connection list
	 * and the D1 row counts reflect what the run just did.
	 */
	const submit = () => {
		runner.begin();
		return async ({
			result
		}: {
			result: { type: string; data?: Record<string, unknown> | null };
		}) => {
			if (result.type === 'success' || result.type === 'failure') {
				runner.settle(result.data as RunnerActionData | null, result.type === 'failure');
				await invalidateAll();
				return;
			}
			runner.abandon('The run did not reach the server.');
		};
	};

	function schemaSkeleton(operation: AvailableOperation | undefined): string {
		if (!operation) return '{}';
		const properties = (operation.input as { properties?: Record<string, unknown> }).properties;
		if (!properties) return '{}';
		const required = new Set(
			((operation.input as { required?: readonly string[] }).required ?? []) as readonly string[]
		);
		const sample: Record<string, unknown> = {};
		for (const [name, definition] of Object.entries(properties)) {
			if (!required.has(name)) continue;
			sample[name] = placeholderFor(definition);
		}
		return JSON.stringify(sample, null, 2);
	}

	function placeholderFor(definition: unknown): unknown {
		const type = (definition as { type?: string }).type;
		if (type === 'number' || type === 'integer') return 0;
		if (type === 'boolean') return false;
		if (type === 'array') return [];
		if (type === 'object') return {};
		return '';
	}

	function pretty(value: unknown): string {
		return JSON.stringify(value, null, 2);
	}

	function timestamp(value: string | null): string {
		return value ? new Date(value).toLocaleString() : '—';
	}
</script>

{#snippet tokenRow(label: string, state: OperationExecutionReport['before'])}
	<div class="grid gap-1">
		<p class="text-xs font-medium">{label}</p>
		<p class="text-xs text-muted-foreground">
			{state.status} · expires {timestamp(state.expiresAt)} · refresh after {timestamp(
				state.refreshAfter
			)}
		</p>
	</div>
{/snippet}

<Card>
	<CardHeader>
		<CardTitle>Run an operation</CardTitle>
		<CardDescription>
			Executes one operation through a stored connection: the executor resolves the encrypted
			credentials, renews the access token if it is due, calls the vendor, and validates the
			response against the operation's output schema. Use “Mark token due” first to make the refresh
			happen on the next run.
		</CardDescription>
	</CardHeader>
	<CardContent class="space-y-6">
		{#if feedback}
			<p
				class="flex items-start gap-2 rounded-lg border px-4 py-3 text-sm {feedback.failed
					? 'border-destructive/40 bg-destructive/5'
					: ''}"
				role={feedback.failed ? 'alert' : 'status'}
			>
				{#if feedback.failed}
					<CircleAlert class="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
				{/if}
				{feedback.text}
			</p>
		{/if}

		{#if connections.length === 0}
			<p class="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
				No active connection to run against. Connect a provider on the Integrations page first.
			</p>
		{:else}
			<div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
				<SubmitForm action="?/execute" class="space-y-4" {submit}>
					<div class="grid gap-1.5">
						<Label for="runner-connection">Connection</Label>
						<select
							id="runner-connection"
							name="connectionId"
							value={connectionId}
							onchange={(event) => runner.chooseConnection(event.currentTarget.value)}
							class="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
						>
							{#each connections as connection (connection.id)}
								<option value={connection.id}>
									{connection.displayName} · {connection.providerId}
								</option>
							{/each}
						</select>
					</div>

					<div class="grid gap-1.5">
						<Label for="runner-operation">Operation</Label>
						<select
							id="runner-operation"
							name="operationId"
							value={operationId}
							onchange={(event) => runner.chooseOperation(event.currentTarget.value)}
							class="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
						>
							{#each forConnection as operation (operation.operationId)}
								<option value={operation.operationId}>
									{operation.operationId} — {operation.summary}
								</option>
							{/each}
						</select>
					</div>

					<div class="grid gap-1.5">
						<div class="flex items-center justify-between gap-3">
							<Label for="runner-input">Input JSON</Label>
							<button
								type="button"
								class="text-xs text-muted-foreground underline underline-offset-4"
								onclick={() => runner.edit(schemaSkeleton(selected))}
							>
								Insert skeleton
							</button>
						</div>
						<textarea
							id="runner-input"
							name="input"
							rows="6"
							spellcheck="false"
							placeholder={'{}'}
							value={input}
							oninput={(event) => runner.edit(event.currentTarget.value)}
							class="w-full rounded-md border border-input bg-transparent px-3 py-2 font-mono text-xs shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
						></textarea>
						<p class="text-xs text-muted-foreground">
							Validated against the operation's input schema before the call. Leave empty for
							<code>{'{}'}</code>.
						</p>
					</div>

					<div class="flex flex-wrap items-center gap-3">
						<!-- The label no longer swaps to "Running…": the spinner says it. -->
						<SubmitButton size="sm" disabled={disabled || runner.running}>
							<Play class="size-4" aria-hidden="true" />Run
						</SubmitButton>
						<SubmitButton
							size="sm"
							variant="outline"
							formaction="?/markRefreshDue"
							disabled={disabled || runner.running}
						>
							<Timer class="size-4" aria-hidden="true" />Mark token due
						</SubmitButton>
						<span class="text-xs text-muted-foreground" role="status">
							{runner.running ? 'Calling the vendor…' : ''}
						</span>
					</div>
				</SubmitForm>

				<div class="min-w-0 space-y-2">
					<p class="text-sm font-medium">Schemas</p>
					<div class="grid gap-2">
						<p class="text-xs text-muted-foreground">Input</p>
						<pre class="max-h-40 overflow-auto rounded-lg border bg-muted/50 p-3 text-xs">{pretty(
								selected?.input ?? {}
							)}</pre>
						<p class="text-xs text-muted-foreground">Output</p>
						<pre class="max-h-40 overflow-auto rounded-lg border bg-muted/50 p-3 text-xs">{pretty(
								selected?.output ?? {}
							)}</pre>
					</div>
				</div>
			</div>
		{/if}

		{#if report}
			<div class="space-y-4 rounded-lg border p-4">
				<div class="flex flex-wrap items-center gap-3">
					{#if report.error}
						<CircleAlert class="size-4 shrink-0 text-destructive" aria-hidden="true" />
						<p class="text-sm font-medium">
							{report.operationId} failed · {report.error.code}
						</p>
					{:else}
						<CircleCheck class="size-4 shrink-0 text-primary" aria-hidden="true" />
						<p class="text-sm font-medium">{report.operationId} succeeded</p>
					{/if}
					<span class="text-xs text-muted-foreground">{report.durationMs} ms</span>
					{#if report.refreshed}
						<span
							class="flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] tracking-wide uppercase"
						>
							<RefreshCw class="size-3" aria-hidden="true" />token refreshed
						</span>
					{/if}
				</div>

				<div class="grid gap-4 sm:grid-cols-2">
					{@render tokenRow('Before the call', report.before)}
					{@render tokenRow('After the call', report.after)}
				</div>

				{#if report.error}
					<p class="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm">
						{report.error.message}{report.error.retryable ? ' (retryable)' : ''}
					</p>
				{:else}
					<div class="min-w-0 space-y-2">
						<p class="text-sm font-medium">Response</p>
						<pre class="max-h-96 overflow-auto rounded-lg border bg-muted/50 p-4 text-xs">{pretty(
								report.output
							)}</pre>
					</div>
				{/if}
			</div>
		{/if}
	</CardContent>
</Card>
