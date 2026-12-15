<script lang="ts">
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { Gauge } from '@lucide/svelte';
	import { formatUsd, type MicroUsd } from '../domain/money';
	import { refusal, isRefusalCode } from '../domain/refusal';
	import type { UsageRecord, UsageReport } from '../domain/usage';

	interface UsageSection {
		readonly report: UsageReport;
		readonly budget: {
			readonly dailyMicroUsd: MicroUsd;
			readonly spentTodayMicroUsd: MicroUsd;
			readonly remainingTodayMicroUsd: MicroUsd;
		};
		/** One agent's latest calls. The organisation's overview has none. */
		readonly recent?: readonly UsageRecord[];
	}

	let {
		usage,
		budgetLabel = 'daily budget',
		description = 'What thinking cost, today and over the last week. Times and days are UTC.'
	}: {
		/** Unawaited: the section streams behind its own skeleton. */
		usage: Promise<UsageSection>;
		/** What the budget is, after "of $X": one agent's, or every agent's added up. */
		budgetLabel?: string;
		description?: string;
	} = $props();

	const share = (part: number, whole: number) =>
		whole <= 0 ? (part > 0 ? 100 : 0) : Math.min(100, Math.round((part / whole) * 100));
	const tokens = (count: number) =>
		count >= 1_000_000
			? `${(count / 1_000_000).toFixed(1)}M`
			: count >= 1_000
				? `${(count / 1_000).toFixed(1)}k`
				: String(count);
	const time = (at: Date) => new Date(at).toISOString().slice(11, 16);
	const why = (record: UsageRecord) =>
		record.refusal && isRefusalCode(record.refusal) ? refusal(record.refusal).message : null;
</script>

<section aria-labelledby="usage-heading" class="space-y-4">
	<div>
		<h2 id="usage-heading" class="text-lg font-semibold">Usage</h2>
		<p class="text-sm text-muted-foreground">{description}</p>
	</div>

	{#await usage}
		<div class="h-48 animate-pulse rounded-lg border bg-muted/40" aria-label="Loading usage"></div>
	{:then { report, budget, recent }}
		<Card>
			<CardHeader>
				<div class="flex items-start gap-3">
					<div class="rounded-lg bg-primary/10 p-2 text-primary">
						<Gauge class="size-5" aria-hidden="true" />
					</div>
					<div class="space-y-1">
						<CardTitle class="text-base">Today</CardTitle>
						<CardDescription>
							{report.totals.today.calls} calls · {report.totals.today.refused} refused · {tokens(
								report.totals.today.inputTokens
							)} tokens in, {tokens(report.totals.today.outputTokens)} out
						</CardDescription>
					</div>
				</div>
			</CardHeader>
			<CardContent class="space-y-2">
				<p class="text-sm" data-testid="spent-today">
					<span class="text-2xl font-semibold tabular-nums"
						>{formatUsd(budget.spentTodayMicroUsd)}</span
					>
					<span class="text-muted-foreground"
						>of {formatUsd(budget.dailyMicroUsd)} {budgetLabel}</span
					>
				</p>
				<div
					class="h-2 overflow-hidden rounded-full bg-muted"
					role="meter"
					aria-label="Daily budget used"
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={share(budget.spentTodayMicroUsd, budget.dailyMicroUsd)}
				>
					<div
						class="h-full rounded-full bg-primary"
						style="width: {share(budget.spentTodayMicroUsd, budget.dailyMicroUsd)}%"
					></div>
				</div>
				<p class="text-xs text-muted-foreground">
					{formatUsd(budget.remainingTodayMicroUsd)} left today · {formatUsd(
						report.totals.window.costMicroUsd
					)} over {report.days} days
				</p>
			</CardContent>
		</Card>

		<div class="grid gap-4 xl:grid-cols-2">
			<Card>
				<CardHeader><CardTitle class="text-base">By day</CardTitle></CardHeader>
				<CardContent>
					{@const peak = Math.max(1, ...report.byDay.map((day) => day.costMicroUsd))}
					<ul class="space-y-1.5 text-sm">
						{#each report.byDay as day (day.day)}
							<li class="grid grid-cols-[6rem_1fr_5rem] items-center gap-2">
								<span class="text-muted-foreground tabular-nums">{day.day.slice(5)}</span>
								<span class="h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
									<span
										class="block h-full rounded-full bg-primary"
										style="width: {share(day.costMicroUsd, peak)}%"
									></span>
								</span>
								<span class="text-right tabular-nums">{formatUsd(day.costMicroUsd)}</span>
							</li>
						{/each}
					</ul>
				</CardContent>
			</Card>

			<Card>
				<CardHeader><CardTitle class="text-base">By model</CardTitle></CardHeader>
				<CardContent>
					{#if report.byModel.length === 0}
						<p class="text-sm text-muted-foreground">No model has been called in this period.</p>
					{:else}
						<div class="overflow-x-auto">
							<table class="w-full text-sm" data-testid="usage-by-model">
								<thead class="text-left text-xs text-muted-foreground">
									<tr>
										<th class="pb-1 font-normal">Model</th>
										<th class="pb-1 pl-3 text-right font-normal whitespace-nowrap">Today</th>
										<th class="pb-1 pl-3 text-right font-normal whitespace-nowrap"
											>{report.days} days</th
										>
										<th class="pb-1 pl-3 text-right font-normal whitespace-nowrap">Calls</th>
										<th class="pb-1 pl-3 text-right font-normal whitespace-nowrap"
											>Tokens in / out</th
										>
									</tr>
								</thead>
								<tbody>
									{#each report.byModel as row (row.model)}
										<tr class="border-t">
											<td class="py-1.5"><code class="text-xs">{row.model}</code></td>
											<td class="py-1.5 pl-3 text-right whitespace-nowrap tabular-nums"
												>{formatUsd(row.todayMicroUsd)}</td
											>
											<td class="py-1.5 pl-3 text-right whitespace-nowrap tabular-nums"
												>{formatUsd(row.costMicroUsd)}</td
											>
											<td class="py-1.5 pl-3 text-right whitespace-nowrap tabular-nums"
												>{row.calls}</td
											>
											<td class="py-1.5 pl-3 text-right whitespace-nowrap tabular-nums">
												{tokens(row.inputTokens)} / {tokens(row.outputTokens)}
											</td>
										</tr>
									{/each}
								</tbody>
							</table>
						</div>
					{/if}
				</CardContent>
			</Card>
		</div>

		{#if recent}
			<Card>
				<CardHeader>
					<CardTitle class="text-base">Latest calls</CardTitle>
					<CardDescription>Every attempt, including refusals, which cost nothing.</CardDescription>
				</CardHeader>
				<CardContent>
					{#if recent.length === 0}
						<p class="text-sm text-muted-foreground">Nothing yet.</p>
					{:else}
						<ul class="divide-y text-sm">
							{#each recent as record (record.id)}
								<li
									class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2"
									data-testid="usage-record"
								>
									<span class="text-muted-foreground tabular-nums">{time(record.at)}</span>
									<span data-testid="usage-outcome">{record.outcome}</span>
									<span class="text-muted-foreground">{record.task}</span>
									{#if record.model}<code class="text-xs">{record.model}</code>{/if}
									{#if record.calls > 1}
										<!-- A thought with tools: several model calls on one reservation (recall R2). -->
										<span class="text-muted-foreground tabular-nums" data-testid="usage-calls"
											>{record.calls} calls</span
										>
									{/if}
									<span class="ml-auto tabular-nums">{formatUsd(record.costMicroUsd)}</span>
									{#if why(record)}
										<span class="w-full text-xs text-muted-foreground">{why(record)}</span>
									{/if}
								</li>
							{/each}
						</ul>
					{/if}
				</CardContent>
			</Card>
		{/if}
	{:catch}
		<p role="alert" class="text-sm text-destructive">Usage could not be read just now.</p>
	{/await}
</section>
