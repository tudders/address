<script lang="ts">
	import { resolve } from '$app/paths';
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { Bot } from '@lucide/svelte';
	import { formatUsd, type MicroUsd } from '../domain/money';

	/** One agent's line in the overview. */
	interface AgentRow {
		readonly handle: string;
		readonly name: string;
		readonly dailyBudgetMicroUsd: MicroUsd;
		readonly todayMicroUsd: MicroUsd;
		readonly windowMicroUsd: MicroUsd;
		readonly calls: number;
	}

	let {
		agents
	}: {
		/** Unawaited: the section streams behind its own skeleton. */
		agents: Promise<readonly AgentRow[]>;
	} = $props();

	const share = (part: number, whole: number) =>
		whole <= 0 ? (part > 0 ? 100 : 0) : Math.min(100, Math.round((part / whole) * 100));
</script>

<section aria-labelledby="agents-heading" class="space-y-4">
	<div>
		<h2 id="agents-heading" class="text-lg font-semibold">Agents</h2>
		<p class="text-sm text-muted-foreground">
			Each agent has its own models and its own daily budget. Open an agent to change them.
		</p>
	</div>

	{#await agents}
		<div class="h-32 animate-pulse rounded-lg border bg-muted/40" aria-label="Loading agents"></div>
	{:then rows}
		<Card>
			<CardHeader>
				<div class="flex items-start gap-3">
					<div class="rounded-lg bg-primary/10 p-2 text-primary">
						<Bot class="size-5" aria-hidden="true" />
					</div>
					<div class="space-y-1">
						<CardTitle class="text-base">Spending by agent</CardTitle>
						<CardDescription>Today against each agent's daily budget, UTC.</CardDescription>
					</div>
				</div>
			</CardHeader>
			<CardContent>
				{#if rows.length === 0}
					<p class="text-sm text-muted-foreground">
						No agents yet. <a href={resolve('/app/agents')} class="underline underline-offset-4"
							>Bring one to life</a
						> and its thinking shows here.
					</p>
				{:else}
					<div class="overflow-x-auto">
						<table class="w-full text-sm" data-testid="thinking-agents">
							<thead class="text-left text-xs text-muted-foreground">
								<tr>
									<th class="pb-1 font-normal">Agent</th>
									<th class="pb-1 font-normal">Today</th>
									<th class="pb-1 text-right font-normal">7 days</th>
									<th class="pb-1 text-right font-normal">Calls</th>
									<th class="pb-1"><span class="sr-only">Settings</span></th>
								</tr>
							</thead>
							<tbody>
								{#each rows as row (row.handle)}
									<tr class="border-t" data-testid="thinking-agent-{row.handle}">
										<td class="py-2 pr-3">
											<div class="font-medium">{row.name}</div>
											<code class="text-xs text-muted-foreground">agent:{row.handle}</code>
										</td>
										<td class="min-w-40 py-2 pr-3">
											<div class="tabular-nums">
												{formatUsd(row.todayMicroUsd)}
												<span class="text-muted-foreground"
													>of {formatUsd(row.dailyBudgetMicroUsd)}</span
												>
											</div>
											<div
												class="mt-1 h-1.5 overflow-hidden rounded-full bg-muted"
												role="meter"
												aria-label="{row.handle}'s daily budget used"
												aria-valuemin={0}
												aria-valuemax={100}
												aria-valuenow={share(row.todayMicroUsd, row.dailyBudgetMicroUsd)}
											>
												<div
													class="h-full rounded-full bg-primary"
													style="width: {share(row.todayMicroUsd, row.dailyBudgetMicroUsd)}%"
												></div>
											</div>
										</td>
										<td class="py-2 text-right tabular-nums">{formatUsd(row.windowMicroUsd)}</td>
										<td class="py-2 text-right tabular-nums">{row.calls}</td>
										<td class="py-2 pl-3 text-right">
											<a
												href={resolve('/app/agents/[handle]/thinking', { handle: row.handle })}
												class="underline underline-offset-4"
												aria-label="Thinking settings for {row.handle}">Settings</a
											>
										</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				{/if}
			</CardContent>
		</Card>
	{:catch}
		<p role="alert" class="text-sm text-destructive">Agents could not be read just now.</p>
	{/await}
</section>
