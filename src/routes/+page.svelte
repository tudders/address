<script lang="ts">
	import { resolve } from '$app/paths';
	import { product } from '$lib/config/product';
	import { Button } from '$lib/components/ui/button';
	import { ArrowRight, Cloud, Database, ShieldCheck, Sparkles } from '@lucide/svelte';

	const features = [
		{
			icon: Cloud,
			title: 'Built for the edge',
			description:
				'Workers, KV, D1, R2, Durable Objects, and Workers AI are represented from the start.'
		},
		{
			icon: ShieldCheck,
			title: 'Identity that is usable',
			description:
				'Better Auth email OTP, Turnstile protection, Google OAuth configuration, and KV sessions.'
		},
		{
			icon: Database,
			title: 'A disciplined data layer',
			description:
				'Typed Drizzle schemas, generated migrations, useful indexes, and local D1 workflows.'
		}
	];
</script>

<svelte:head>
	<title>{product.name} — {product.tagline}</title>
	<meta name="description" content={product.purpose} />
</svelte:head>

<div class="min-h-screen overflow-hidden bg-[#f7f5f0] text-stone-950">
	<header class="mx-auto flex max-w-7xl items-center justify-between px-6 py-6 lg:px-8">
		<a href={resolve('/')} class="flex items-center gap-3 font-semibold">
			<span class="grid size-9 place-items-center rounded-xl bg-stone-950 text-sm text-white"
				>S</span
			>
			{product.name}
		</a>
		<Button href={resolve('/login')} variant="outline" class="bg-white/70">Sign in</Button>
	</header>

	<main>
		<section
			class="relative mx-auto grid max-w-7xl items-center gap-16 px-6 pb-24 pt-16 lg:grid-cols-[1.1fr_0.9fr] lg:px-8 lg:pb-32 lg:pt-24"
		>
			<div class="relative z-10">
				<div
					class="mb-6 inline-flex items-center gap-2 rounded-full border border-stone-300 bg-white/70 px-3 py-1 text-xs font-medium"
				>
					<Sparkles class="size-3.5" aria-hidden="true" />
					SvelteKit × Cloudflare × Better Auth
				</div>
				<h1 class="max-w-4xl text-5xl font-semibold leading-[0.98] tracking-[-0.05em] sm:text-7xl">
					A starter with a point of view—and room for yours.
				</h1>
				<p class="mt-8 max-w-2xl text-lg leading-8 text-stone-600">{product.purpose}</p>
				<div class="mt-10 flex flex-wrap items-center gap-3">
					<Button href={resolve('/login')} size="lg">
						{product.primaryAction}
						<ArrowRight aria-hidden="true" />
					</Button>
					<a href="#foundation" class="px-3 py-2 text-sm font-medium">Explore the foundation</a>
				</div>
			</div>

			<div class="relative">
				<div class="absolute -inset-24 rounded-full bg-amber-300/30 blur-3xl"></div>
				<div
					class="relative rotate-2 rounded-[2rem] border border-stone-300 bg-stone-950 p-4 shadow-2xl shadow-stone-500/20"
				>
					<div class="rounded-[1.4rem] bg-stone-900 p-6 text-stone-100">
						<div class="flex items-center justify-between border-b border-white/10 pb-5">
							<div>
								<p class="text-xs text-stone-400">Product signal</p>
								<p class="mt-1 font-medium">Foundation is ready</p>
							</div>
							<span class="size-2 rounded-full bg-emerald-400"></span>
						</div>
						<div class="mt-6 grid gap-3 sm:grid-cols-2">
							{#each [['Edge runtime', 'Cloudflare Workers'], ['Identity', 'Passwordless OTP'], ['Data', 'D1 + Drizzle'], ['Quality', 'Vitest + Playwright']] as signal (signal[0])}
								<div class="rounded-xl border border-white/10 bg-white/5 p-4">
									<p class="text-xs text-stone-400">{signal[0]}</p>
									<p class="mt-2 text-sm font-medium">{signal[1]}</p>
								</div>
							{/each}
						</div>
					</div>
				</div>
			</div>
		</section>

		<section id="foundation" class="border-y border-stone-200 bg-white/70">
			<div class="mx-auto grid max-w-7xl gap-px bg-stone-200 md:grid-cols-3">
				{#each features as feature (feature.title)}
					{@const Icon = feature.icon}
					<div class="bg-white p-8 lg:p-10">
						<Icon class="size-5" aria-hidden="true" />
						<h2 class="mt-8 text-lg font-semibold">{feature.title}</h2>
						<p class="mt-3 text-sm leading-6 text-stone-600">{feature.description}</p>
					</div>
				{/each}
			</div>
		</section>
	</main>

	<footer
		class="mx-auto flex max-w-7xl flex-col gap-3 px-6 py-10 text-sm text-stone-500 sm:flex-row sm:items-center sm:justify-between lg:px-8"
	>
		<p>{product.name}. Give it a name, a focus, and a reason to exist.</p>
		<p>Built on Svelte 5 and Cloudflare Workers.</p>
	</footer>
</div>
