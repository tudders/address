<script lang="ts">
	import { goto, invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { Button } from '$lib/components/ui/button';
	import { ThemeToggle } from '$lib/components/ui/theme-toggle';
	import { Card, CardContent, CardDescription, CardHeader } from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';
	import { Label } from '$lib/components/ui/label';
	import { product } from '$lib/config/product';
	import { authClient } from '$lib/modules/auth/adapters/better-auth/client';
	import { ArrowLeft, Mail, ShieldCheck } from '@lucide/svelte';
	import { otpRequestErrorMessage, otpVerificationErrorMessage } from './login-errors';
	import Turnstile from './turnstile.svelte';

	// `redirectTo` has already been checked as an internal path on the server (`safeRedirect`), so it
	// is safe to navigate to. It defaults to the app for a plain sign-in.
	let { turnstileSiteKey, redirectTo = '/app' }: { turnstileSiteKey: string; redirectTo?: string } =
		$props();
	let email = $state('');
	let otp = $state('');
	let captchaToken = $state('');
	let step = $state<'email' | 'code'>('email');
	let pending = $state(false);
	let errorMessage = $state('');

	async function requestCode(event: SubmitEvent) {
		event.preventDefault();
		if (!captchaToken) return;
		pending = true;
		errorMessage = '';
		try {
			const { error } = await authClient.emailOtp.sendVerificationOtp({
				email,
				type: 'sign-in',
				fetchOptions: { headers: { 'x-captcha-response': captchaToken } }
			});
			if (error) {
				errorMessage = otpRequestErrorMessage(error);
				return;
			}
			step = 'code';
		} catch {
			errorMessage = otpRequestErrorMessage();
		} finally {
			pending = false;
		}
	}

	async function verifyCode(event: SubmitEvent) {
		event.preventDefault();
		pending = true;
		errorMessage = '';
		try {
			const { error } = await authClient.signIn.emailOtp({ email, otp });
			if (error) {
				errorMessage = otpVerificationErrorMessage(error);
				return;
			}
			await invalidateAll();
			// Not `resolve()`: that takes a statically known route id, and this destination is only
			// known at runtime. It is a plain internal path — `safeRedirect` on the server has already
			// rejected anything that could leave this origin — and no base path is configured.
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			await goto(redirectTo);
		} catch {
			errorMessage = otpVerificationErrorMessage();
		} finally {
			pending = false;
		}
	}
</script>

<div class="relative grid min-h-screen lg:grid-cols-[0.9fr_1.1fr]">
	<ThemeToggle class="absolute top-4 right-4 z-10 lg:right-auto lg:left-4" />
	<div class="flex min-h-screen items-center justify-center p-6 sm:p-10">
		<div class="w-full max-w-md">
			<a
				href={resolve('/')}
				class="mb-10 inline-flex items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground"
			>
				<ArrowLeft class="size-4" aria-hidden="true" /> Back home
			</a>
			<Card class="shadow-none">
				<CardHeader>
					<div
						class="mb-4 grid size-11 place-items-center rounded-xl bg-primary text-primary-foreground"
					>
						<Mail class="size-5" aria-hidden="true" />
					</div>
					<h1 class="text-2xl font-semibold">
						{step === 'email' ? 'Welcome back' : 'Check your inbox'}
					</h1>
					<CardDescription>
						{step === 'email'
							? 'Enter your email and we’ll send a one-time sign-in code.'
							: `Enter the six-digit code sent to ${email}.`}
					</CardDescription>
				</CardHeader>
				<CardContent>
					{#if step === 'email'}
						<form class="space-y-5" onsubmit={requestCode}>
							<div class="space-y-2">
								<Label for="email">Email address</Label>
								<Input
									id="email"
									type="email"
									autocomplete="email"
									bind:value={email}
									required
									placeholder="you@example.com"
								/>
							</div>
							<Turnstile siteKey={turnstileSiteKey} onToken={(token) => (captchaToken = token)} />
							{#if errorMessage}<p class="text-sm text-destructive" role="alert">
									{errorMessage}
								</p>{/if}
							<Button class="w-full" type="submit" loading={pending} disabled={!captchaToken}>
								Send one-time code
							</Button>
						</form>
					{:else}
						<form class="space-y-5" onsubmit={verifyCode}>
							<div class="space-y-2">
								<Label for="otp">One-time code</Label>
								<Input
									id="otp"
									inputmode="numeric"
									autocomplete="one-time-code"
									maxlength={6}
									bind:value={otp}
									required
									class="text-center text-lg tracking-[0.4em]"
								/>
							</div>
							{#if errorMessage}<p class="text-sm text-destructive" role="alert">
									{errorMessage}
								</p>{/if}
							<Button class="w-full" type="submit" loading={pending} disabled={otp.length !== 6}>
								Verify and continue
							</Button>
							<Button
								class="w-full"
								type="button"
								variant="ghost"
								onclick={() => {
									step = 'email';
									otp = '';
									errorMessage = '';
								}}
							>
								Use another email
							</Button>
						</form>
					{/if}
				</CardContent>
			</Card>
		</div>
	</div>
	<div
		class="relative hidden overflow-hidden bg-secondary p-12 text-secondary-foreground lg:flex lg:flex-col lg:justify-between"
	>
		<div
			class="absolute inset-0 bg-[radial-gradient(circle_at_75%_20%,color-mix(in_oklch,var(--primary)_35%,transparent),transparent_35%)]"
		></div>
		<p class="relative text-sm font-medium">{product.name}</p>
		<div class="relative max-w-xl">
			<ShieldCheck class="mb-8 size-10 text-primary" aria-hidden="true" />
			<blockquote class="text-4xl font-medium leading-tight tracking-tight">
				Passwordless by design. Fast at the edge. Ready for the product decisions that matter.
			</blockquote>
			<p class="mt-8 text-sm text-secondary-foreground/80">
				Email OTP · Turnstile · KV sessions · D1 persistence
			</p>
		</div>
	</div>
</div>
