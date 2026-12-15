<!--
	Actions that wait for an admin (agents stage 6, ADR 0005 rule 5b): what each would do, who asked,
	why it waits, and the threads its turn read first (recall R2, `cites`), linked. Every member sees them; only an admin gets Grant and Revoke. Deciding is an
	enhanced form action, so the page is never reloaded; a decided approval leaves the list, and the
	trail and chat show what followed.

	Approvals are pushed (agents stage 8): an `approval` frame on the agent's live socket adds a new
	card, or takes one away when an admin decided it, on every member's open page. Frames are not
	replayed after a gap, so a socket that reconnects reads the pending list again, once.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { SubmitButton, SubmitForm } from '$lib/components/ui/form';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { onMount, untrack } from 'svelte';
	import type { AgentId } from '../domain/agent';
	import { approvalReasonText, type ApprovalStatus, type ApprovalView } from '../domain/approval';
	import { citedRead } from './cited-read';
	import { initiatorLabel } from './initiator-label';
	import type { LiveChannel } from './live-channel.svelte';

	let {
		agentId,
		approvals,
		hooks,
		live,
		canDecide = false
	}: {
		agentId: AgentId;
		/** The pending approvals, newest first. */
		approvals: readonly ApprovalView[];
		/** The page's hooks slice, to name a webhook that asked. Every member has it; never a secret. */
		hooks: Promise<readonly { readonly id: string; readonly givenTo: string }[]>;
		/** The page's socket to this agent's home. The chat section starts it. */
		live: LiveChannel;
		/** Whether this member may grant or revoke (`agent: manage`, an admin). */
		canDecide?: boolean;
	} = $props();

	let waiting = $state<ApprovalView[]>(untrack(() => [...approvals]));
	let issued = $state<readonly { readonly id: string; readonly givenTo: string }[]>([]);
	let problem = $state<string | null>(null);
	let decided = $state<string | null>(null);

	const decidedText = (status: ApprovalStatus) =>
		status === 'granted' ? 'Granted. The agent will act shortly.' : 'Declined.';

	/** The ids a frame brought while the pending list was being read again: newer than that read. */
	let pushedMeanwhile: string[] | null = null;

	/** A pushed approval: a new one joins the list; one decided here or elsewhere leaves it. */
	function pushed(approval: ApprovalView) {
		pushedMeanwhile?.push(approval.id);
		const index = waiting.findIndex((existing) => existing.id === approval.id);
		if (approval.status === 'pending') {
			if (index === -1) waiting.unshift(approval);
			else waiting[index] = approval;
		} else if (index !== -1) {
			waiting.splice(index, 1);
			decided = decidedText(approval.status);
		}
	}

	/** After a gap in the socket: the pending list as it is now, keeping what a frame brought since. */
	async function reread() {
		if (pushedMeanwhile) return;
		const since: string[] = (pushedMeanwhile = []);
		try {
			const response = await fetch(
				`${resolve('/api/agents/[agent]/approvals', { agent: agentId })}?status=pending`,
				{ headers: { accept: 'application/json' } }
			);
			if (!response.ok) return;
			const page = (await response.json()) as { items: ApprovalView[] };
			waiting = [
				...waiting.filter((approval) => since.includes(approval.id)),
				...page.items.filter((approval) => !since.includes(approval.id))
			];
		} catch {
			// The list stays as it was; the next reconnect reads it again.
		} finally {
			pushedMeanwhile = null;
		}
	}

	onMount(() => {
		void hooks.then(
			(page) => (issued = page),
			() => {}
		);
		let opened = false;
		return live.on({
			frame(frame) {
				if (frame.type === 'approval') pushed(frame.approval);
				else if (frame.type === 'ready') {
					if (opened) void reread();
					opened = true;
				}
			}
		});
	});

	const decide: SubmitFunction = ({ formData }) => {
		const id = String(formData.get('approvalId'));
		const decision = String(formData.get('decision'));
		return async ({ result }) => {
			if (result.type === 'success') {
				waiting = waiting.filter((approval) => approval.id !== id);
				decided = decidedText(decision === 'grant' ? 'granted' : 'revoked');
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
				{@const asker = initiatorLabel(approval.action.initiator, issued)}
				<li class="flex flex-wrap items-center gap-3 p-4 text-sm" data-testid="approval">
					<div class="grid min-w-0 flex-1 gap-1">
						<span class="font-medium" data-testid="approval-summary">{approval.action.summary}</span
						>
						<span class="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
							<!-- A member is shown by key, as before; a mail sender or a webhook by name. -->
							<span class="break-all"
								>asked by
								<span data-testid="approval-initiator"
									>{#if asker === approval.action.initiator}<code>{asker}</code
										>{:else}{asker}{/if}</span
								></span
							>
							<span data-testid="approval-reason">waits: {approvalReasonText(approval.reason)}</span
							>
							{#if approval.tainted}<span>after reading someone else's words</span>{/if}
							<span>{new Date(approval.requestedAt).toLocaleString()}</span>
						</span>
						{#if approval.action.cites?.length}
							<!-- What the turn read before it asked (recall R2): an admin weighs the action on it. -->
							<span class="text-xs text-muted-foreground" data-testid="approval-cites"
								>read first:
								{#each approval.action.cites as cite, index (cite.id)}
									{@const read = citedRead(cite)}
									{#if index > 0},
									{/if}
									{#if read.placeId && read.threadId}<a
											class="break-all underline underline-offset-4"
											href={resolve('/app/places/[place]/[threadId]', {
												place: read.placeId,
												threadId: read.threadId
											})}><code>{cite.address}</code></a
										>{:else}<code class="break-all">{cite.address}</code>{/if}
									(version {read.version}, read {read.readAt.toLocaleString()})
								{/each}</span
							>
						{/if}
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
