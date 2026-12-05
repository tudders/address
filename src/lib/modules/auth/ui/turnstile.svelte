<script lang="ts">
	import { onMount } from 'svelte';

	let { siteKey, onToken }: { siteKey: string; onToken: (token: string) => void } = $props();
	let container = $state<HTMLDivElement>();

	type TurnstileApi = {
		render: (
			element: HTMLElement,
			options: {
				sitekey: string;
				callback: (token: string) => void;
				'expired-callback': () => void;
				'error-callback': () => void;
			}
		) => string;
		remove: (widgetId: string) => void;
	};

	onMount(() => {
		if (!siteKey) {
			onToken('local-development');
			return;
		}

		let widgetId: string | undefined;
		const render = () => {
			const turnstile = (window as Window & { turnstile?: TurnstileApi }).turnstile;
			if (!turnstile || !container || widgetId) return;
			widgetId = turnstile.render(container, {
				sitekey: siteKey,
				callback: onToken,
				'expired-callback': () => onToken(''),
				'error-callback': () => onToken('')
			});
		};

		const existing = document.querySelector<HTMLScriptElement>('script[data-turnstile]');
		const script = existing ?? document.createElement('script');
		if (!existing) {
			script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
			script.async = true;
			script.defer = true;
			script.dataset.turnstile = 'true';
			document.head.appendChild(script);
		}

		if ((window as Window & { turnstile?: TurnstileApi }).turnstile) render();
		else script.addEventListener('load', render, { once: true });

		return () => {
			script.removeEventListener('load', render);
			const turnstile = (window as Window & { turnstile?: TurnstileApi }).turnstile;
			if (widgetId && turnstile) turnstile.remove(widgetId);
		};
	});
</script>

{#if siteKey}
	<div bind:this={container} class="min-h-16" aria-label="Bot protection challenge"></div>
{:else}
	<p class="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
		Turnstile is bypassed locally. Add its keys to test the production challenge.
	</p>
{/if}
