<script lang="ts">
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';
	import { ChevronDown, Database, KeyRound, Search } from '@lucide/svelte';
	import type { DatabaseTable } from '../domain/database-table';

	let { tables }: { tables: readonly DatabaseTable[] } = $props();

	let query = $state('');
	let expanded = $state<string | null>(null);

	const matched = $derived(
		tables.filter((table) => {
			const needle = query.trim().toLowerCase();
			if (!needle) return true;
			return (
				table.name.toLowerCase().includes(needle) ||
				table.columns.some((column) => column.name.toLowerCase().includes(needle))
			);
		})
	);

	const totalRows = $derived(tables.reduce((running, table) => running + (table.rowCount ?? 0), 0));

	function toggle(name: string): void {
		expanded = expanded === name ? null : name;
	}
</script>

<Card>
	<CardHeader>
		<div class="flex flex-wrap items-start justify-between gap-4">
			<div class="flex items-start gap-3">
				<div class="rounded-lg bg-primary/10 p-2 text-primary">
					<Database class="size-5" aria-hidden="true" />
				</div>
				<div>
					<CardTitle>D1 tables</CardTitle>
					<CardDescription>
						{tables.length} table{tables.length === 1 ? '' : 's'} in this environment ·
						{totalRows.toLocaleString()} row{totalRows === 1 ? '' : 's'} total. Read live from
						<code>sqlite_master</code>, so it shows what is deployed here rather than what the
						migration files declare.
					</CardDescription>
				</div>
			</div>
			<div class="relative w-full sm:w-64">
				<Search
					class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
					aria-hidden="true"
				/>
				<Input
					bind:value={query}
					class="pl-9"
					type="search"
					placeholder="Search"
					aria-label="Search tables and columns"
				/>
			</div>
		</div>
	</CardHeader>
	<CardContent>
		{#if tables.length === 0}
			<p class="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
				No tables found. Apply migrations with <code>bun run db:migrate:local</code>.
			</p>
		{:else if matched.length === 0}
			<p class="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
				No table or column matches “{query}”.
			</p>
		{:else}
			<ul class="divide-y rounded-lg border">
				{#each matched as table (table.name)}
					{@const open = expanded === table.name}
					<li>
						<button
							type="button"
							class="flex w-full items-center gap-3 p-4 text-left"
							aria-expanded={open}
							aria-controls="columns-{table.name}"
							onclick={() => toggle(table.name)}
						>
							<ChevronDown
								class="size-4 shrink-0 text-muted-foreground transition-transform {open
									? ''
									: '-rotate-90'}"
								aria-hidden="true"
							/>
							<span class="min-w-0 flex-1">
								<code class="text-sm font-medium">{table.name}</code>
								{#if table.kind === 'view'}
									<span
										class="ml-2 rounded-full border px-2 py-0.5 text-[10px] tracking-wide uppercase"
									>
										view
									</span>
								{/if}
							</span>
							<span class="shrink-0 text-xs text-muted-foreground">
								{table.rowCount === null
									? 'rows unknown'
									: `${table.rowCount.toLocaleString()} rows`}
								· {table.columns.length} column{table.columns.length === 1 ? '' : 's'}
							</span>
						</button>
						{#if open}
							<div id="columns-{table.name}" class="border-t bg-muted/30 px-4 py-3">
								<ul class="grid gap-x-6 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
									{#each table.columns as column (column.name)}
										<li class="flex items-baseline gap-2 text-xs">
											{#if column.primaryKey}
												<KeyRound class="size-3 shrink-0 text-primary" aria-label="Primary key" />
											{/if}
											<code class="truncate">{column.name}</code>
											<span class="text-muted-foreground">
												{column.type.toLowerCase() || 'any'}{column.notNull ? ' · not null' : ''}
											</span>
										</li>
									{/each}
								</ul>
							</div>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</CardContent>
</Card>
