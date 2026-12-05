<script lang="ts">
	import { product } from '$lib/config/product';
	import { LoginPage } from '$lib/modules/auth/client';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>Sign in — {product.name}</title>
	<meta name="description" content="Passwordless sign in" />
</svelte:head>

<LoginPage turnstileSiteKey={data.turnstileSiteKey} redirectTo={data.redirectTo} />
