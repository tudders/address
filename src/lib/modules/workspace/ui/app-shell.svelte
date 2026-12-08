<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { Button } from '$lib/components/ui/button';
	import { ThemeToggle } from '$lib/components/ui/theme-toggle';
	import { product } from '$lib/config/product';
	import { authClient } from '$lib/modules/auth/client';
	import { Home, LogOut, Menu, X } from '@lucide/svelte';
	import type { Snippet } from 'svelte';

	let { children, user }: { children: Snippet; user: { name: string; email: string } } = $props();
	let mobileOpen = $state(false);
	let signingOut = $state(false);
	const initials = $derived(
		user.name
			.split(/\s+/)
			.map((part) => part[0])
			.join('')
			.slice(0, 2)
			.toUpperCase()
	);

	// `/app` is an exact match and everything else is a prefix: Settings has to stay lit while the
	// reader is on `/app/settings/organisation`, and `/app` would otherwise prefix-match every route
	// in the shell.
	function isCurrent(href: string, pathname: string): boolean {
		return href === '/app'
			? pathname === href
			: pathname === href || pathname.startsWith(`${href}/`);
	}

	async function signOut() {
		signingOut = true;
		await authClient.signOut();
		await goto(resolve('/'));
	}
</script>

<div class="min-h-screen bg-muted/30">
	{#if mobileOpen}
		<button
			class="fixed inset-0 z-30 bg-black/40 lg:hidden"
			aria-label="Close navigation"
			onclick={() => (mobileOpen = false)}
		></button>
	{/if}
	<aside
		class:translate-x-0={mobileOpen}
		class="fixed inset-y-0 left-0 z-40 flex w-72 -translate-x-full flex-col border-r border-sidebar-border bg-sidebar p-4 transition-transform lg:translate-x-0"
	>
		<div class="flex h-12 items-center justify-between px-2">
			<a href={resolve('/app')} class="flex items-center gap-2 font-semibold">
				<span class="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground"
					>A</span
				>
				{product.name}
			</a>
			<Button variant="ghost" size="icon" class="lg:hidden" onclick={() => (mobileOpen = false)}>
				<X aria-hidden="true" /><span class="sr-only">Close navigation</span>
			</Button>
		</div>
		<nav class="mt-8 space-y-1" aria-label="Application">
			{#each product.nav as item (item.href)}
				{@const current = isCurrent(item.href, page.url.pathname)}
				<a
					href={resolve(item.href)}
					onclick={() => (mobileOpen = false)}
					aria-current={current ? 'page' : undefined}
					class:bg-sidebar-accent={current}
					class="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-accent"
				>
					<Home class="size-4" aria-hidden="true" />{item.label}
					{#if item.soon}<span class="ml-auto text-[10px] text-muted-foreground">Soon</span>{/if}
				</a>
			{/each}
		</nav>
		<div class="mt-auto rounded-xl border bg-background p-3">
			<p class="text-sm font-medium">Shape this starter</p>
			<p class="mt-1 text-xs text-muted-foreground">Define the next vertical slice.</p>
		</div>
	</aside>
	<div class="lg:pl-72">
		<header
			class="sticky top-0 z-20 flex h-16 items-center gap-3 border-b bg-background/90 px-4 backdrop-blur md:px-8"
		>
			<Button variant="ghost" size="icon" class="lg:hidden" onclick={() => (mobileOpen = true)}>
				<Menu aria-hidden="true" /><span class="sr-only">Open navigation</span>
			</Button>
			<div class="min-w-0 flex-1">
				<p class="truncate text-sm font-medium">Authenticated workspace</p>
				<p class="truncate text-xs text-muted-foreground">{user.email}</p>
			</div>
			<div
				class="grid size-9 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground"
			>
				{initials || 'SC'}
			</div>
			<ThemeToggle />
			<Button variant="ghost" size="icon" loading={signingOut} onclick={signOut}>
				{#if !signingOut}<LogOut aria-hidden="true" />{/if}
				<span class="sr-only">Sign out</span>
			</Button>
		</header>
		<main class="mx-auto max-w-7xl p-4 md:p-8">{@render children()}</main>
	</div>
</div>
