<!--
	Actions that wait for an admin (agents stage 6, ADR 0005 rule 5b): what each would do, who asked,
	and why it waits. Every member sees them; only an admin gets Grant and Revoke. Deciding is an
	enhanced form action, so the page is never reloaded; a decided approval leaves the list, and the
	trail and chat show what followed. Approvals are polled, not pushed (live updates are stage 8).
-->
<script lang="ts">
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { untrack } from 'svelte';
	import { approvalReasonText, type ApprovalView } from '../domain/approval';

	let {
		approvals,
		canDecide = false
	}: {
		/** The pending approvals, newest first. */
		approvals: readonly ApprovalView[];
		/** Whether this member may grant or revoke (`agent: manage`, an admin). */
		canDecide?: boolean;
	} = $props();

	let waiting = $state<ApprovalView[]>(untrack(() => [...approvals]));
	let problem = $state<string | null>(null);
	let decided = $state<string | null>(null);

	const decide: SubmitFunction = ({ formData }) => {
		const id = String(formData.get('approvalId'));
		const decision = String(formData.get('decision'));
		return async ({ result }) => {
			if (result.type === 'success') {
				waiting = waiting.filter((approval) => approval.id !== id);
				decided = decision === 'grant' ? 'Granted. The agent will act shortly.' : 'Declined.';
				problem = null;
			} else if (result.type === 'failure') {
				problem = String(result.data?.message ?? 'That decision could not be recorded.');
			} else {
				problem = 'That decision could not be recorded. Try again.';
			}
		};
	};
</script>

<div class="space-y-2" data-testid="approvals">
	<h3 class="text-sm font-semibold">Waiting for approval</h3>
	{#if waiting.length === 0}
		<p class="text-sm text-muted-foreground">Nothing is waiting for an admin.</p>
	{:else}
		<ul class="divide-y rounded-lg border" aria-label="Waiting for approval">
			{#each waiting as approval (approval.id)}
				<li class="flex flex-wrap items-center gap-3 p-4 text-sm" data-testid="approval">
					<div class="grid min-w-0 flex-1 gap-1">
						<span class="font-medium" data-testid="approval-summary">{approval.action.summary}</span
						>
						<span class="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
							<span>asked by <code>{approval.action.initiator}</code></span>
							<span data-testid="approval-reason">waits: {approvalReasonText(approval.reason)}</span
							>
							{#if approval.tainted}<span>after reading someone else's words</span>{/if}
							<span>{new Date(approval.requestedAt).toLocaleString()}</span>
						</span>
					</div>
					{#if canDecide}
						<div class="flex gap-2">
							<SubmitForm action="?/decideApproval" submit={decide}>
								<input type="hidden" name="approvalId" value={approval.id} />
								<input type="hidden" name="decision" value="grant" />
								<SubmitButton size="sm" aria-label={`Grant: ${approval.action.summary}`}
									>Grant</SubmitButton
								>
							</SubmitForm>
							<SubmitForm action="?/decideApproval" submit={decide}>
								<input type="hidden" name="approvalId" value={approval.id} />
								<input type="hidden" name="decision" value="revoke" />
								<SubmitButton
									size="sm"
									variant="outline"
									aria-label={`Revoke: ${approval.action.summary}`}>Revoke</SubmitButton
								>
							</SubmitForm>
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
	{#if decided}<p class="text-sm text-muted-foreground" role="status">{decided}</p>{/if}
	{#if problem}<p class="text-sm text-destructive" role="alert">{problem}</p>{/if}
</div>
