<script lang="ts">
	// Paints `scene.ts` onto a canvas behind the hero copy. Decorative: the canvas is hidden from
	// assistive tech, and without JavaScript the hero is the copy on a plain background.
	import type { Snippet } from 'svelte';
	import {
		TONE_COUNT,
		createFrame,
		createWorld,
		layoutView,
		renderWorld,
		stepWorld,
		type Frame,
		type Grid,
		type Pointer
	} from './scene';

	let { children, class: className = '' }: { children: Snippet; class?: string } = $props();

	let container = $state<HTMLDivElement>();
	let canvas = $state<HTMLCanvasElement>();

	// Tone index (see `Tone` in scene.ts) to a semantic token and its four drawing strengths.
	// Gold glyphs use --accent-foreground: the palette's gold that stays legible as text on light.
	const TONES: Record<number, [token: string, alphas: [number, number, number, number]]> = {
		1: ['--muted-foreground', [0.2, 0.32, 0.45, 0.6]], // ether
		2: ['--muted-foreground', [0.22, 0.36, 0.5, 0.65]], // ocean
		3: ['--foreground', [0.3, 0.5, 0.7, 0.92]], // land
		4: ['--accent-foreground', [0.3, 0.5, 0.72, 0.95]], // trail
		5: ['--accent-foreground', [1, 1, 1, 1]], // agent
		6: ['--accent-foreground', [0.45, 0.65, 0.85, 1]], // node
		7: ['--foreground', [0.45, 0.65, 0.85, 1]], // label
		8: ['--muted-foreground', [0.3, 0.5, 0.7, 0.9]], // lens
		9: ['--chart-2', [0.45, 0.65, 0.85, 1]] // receipt
	};
	// Dark ink on a light page reads far heavier than light ink on a dark one, so on light the
	// texture tones are thinned and the gold agents, trails and receipts keep the stage.
	const LIGHT_ALPHAS: Record<number, [number, number, number, number]> = {
		1: [0.12, 0.2, 0.28, 0.4], // ether
		2: [0.1, 0.18, 0.28, 0.4], // ocean
		3: [0.12, 0.2, 0.3, 0.42], // land
		8: [0.2, 0.32, 0.45, 0.6] // lens
	};
	const BASE_PITCH = 0.32;
	const FRAME_SECONDS = 1 / 30;

	$effect(() => {
		const host = container;
		const surface = canvas;
		const ctx = surface?.getContext('2d');
		if (!host || !surface || !ctx) return;

		const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		const world = createWorld(Math.floor(Math.random() * 1e9));
		// Char code to string, so painting allocates nothing per glyph.
		const glyphs: string[] = [];
		let colors: string[] = [];
		let alphas: number[][] = [];
		let grid: Grid = { cols: 0, rows: 0, cellW: 1, cellH: 1 };
		let frame: Frame = createFrame(grid);
		let layout = layoutView(1, 1);
		let width = 0;
		let height = 0;
		let pointer: Pointer | null = null;
		let slowed = new Set<number>();
		let yawOffset = 0;
		let pitch = BASE_PITCH;
		let targetYaw = 0;
		let targetPitch = BASE_PITCH;

		const readColors = () => {
			const styles = getComputedStyle(document.documentElement);
			colors = Array.from({ length: TONE_COUNT }, (_, tone) =>
				TONES[tone] ? styles.getPropertyValue(TONES[tone][0]).trim() : ''
			);
			const light = !document.documentElement.classList.contains('dark');
			alphas = Array.from(
				{ length: TONE_COUNT },
				(_, tone) => (light && LIGHT_ALPHAS[tone]) || TONES[tone]?.[1] || []
			);
		};

		const resize = () => {
			const rect = host.getBoundingClientRect();
			width = rect.width;
			height = rect.height;
			const dpr = Math.min(window.devicePixelRatio || 1, 2);
			surface.width = Math.round(width * dpr);
			surface.height = Math.round(height * dpr);
			// Resizing the canvas resets its state, so the font and transform go on afterwards.
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			const fontSize = width < 640 ? 11 : 12;
			ctx.font = `${fontSize}px ${getComputedStyle(surface).fontFamily}`;
			ctx.textBaseline = 'top';
			const cellW = ctx.measureText('M').width;
			const cellH = Math.round(fontSize * 1.3);
			grid = { cols: Math.ceil(width / cellW), rows: Math.ceil(height / cellH), cellW, cellH };
			frame = createFrame(grid);
			layout = layoutView(width, height);
		};

		// Draw cells grouped by style so each fill colour and opacity is set once per frame.
		const counts = new Uint32Array(TONE_COUNT * 4 + 1);
		let order = new Uint32Array(0);
		const paint = () => {
			ctx.clearRect(0, 0, width, height);
			const { codes, styles } = frame;
			if (order.length !== codes.length) order = new Uint32Array(codes.length);
			counts.fill(0);
			for (let i = 0; i < codes.length; i++) if (codes[i]) counts[styles[i] + 1]++;
			for (let s = 1; s < counts.length; s++) counts[s] += counts[s - 1];
			const cursor = counts.slice();
			for (let i = 0; i < codes.length; i++) if (codes[i]) order[cursor[styles[i]]++] = i;
			for (let s = 0; s < counts.length - 1; s++) {
				if (counts[s] === counts[s + 1] || !colors[s >> 2]) continue;
				ctx.fillStyle = colors[s >> 2];
				ctx.globalAlpha = alphas[s >> 2][s & 3];
				for (let k = counts[s]; k < counts[s + 1]; k++) {
					const i = order[k];
					const glyph = (glyphs[codes[i]] ??= String.fromCharCode(codes[i]));
					ctx.fillText(glyph, (i % grid.cols) * grid.cellW, Math.floor(i / grid.cols) * grid.cellH);
				}
			}
			ctx.globalAlpha = 1;
		};

		const draw = () => {
			renderWorld(
				world,
				grid,
				{ ...layout, yaw: world.time * 0.05 + yawOffset, pitch },
				pointer,
				frame
			);
			slowed = new Set(frame.hovered);
			paint();
		};

		// The globe turns a little toward the pointer, as if looking at it.
		const aim = (event: PointerEvent) => {
			const rect = host.getBoundingClientRect();
			pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top };
			targetYaw = ((pointer.x - layout.cx) / Math.max(width, 1)) * 0.9;
			targetPitch = BASE_PITCH - ((pointer.y - layout.cy) / Math.max(height, 1)) * 0.5;
			if (reduceMotion) {
				yawOffset = targetYaw;
				pitch = targetPitch;
				requestDraw();
			}
		};
		const release = () => {
			pointer = null;
			targetYaw = 0;
			targetPitch = BASE_PITCH;
			if (reduceMotion) {
				yawOffset = 0;
				pitch = BASE_PITCH;
				requestDraw();
			}
		};

		let pending = 0;
		const requestDraw = () => {
			if (!pending) pending = requestAnimationFrame(() => ((pending = 0), draw()));
		};

		let raf = 0;
		let last = 0;
		let carry = 0;
		const tick = (now: number) => {
			raf = requestAnimationFrame(tick);
			carry += Math.min((now - (last || now)) / 1000, 0.1);
			last = now;
			if (carry < FRAME_SECONDS) return;
			const ease = 1 - Math.exp(-carry * 3);
			yawOffset += (targetYaw - yawOffset) * ease;
			pitch += (targetPitch - pitch) * ease;
			stepWorld(world, carry, slowed);
			carry = 0;
			draw();
		};

		let onScreen = true;
		const sync = () => {
			const run = !reduceMotion && onScreen && document.visibilityState === 'visible';
			if (run && !raf) {
				last = 0;
				raf = requestAnimationFrame(tick);
			} else if (!run && raf) {
				cancelAnimationFrame(raf);
				raf = 0;
			}
		};

		readColors();
		resize();
		draw();
		sync();

		const resizeObserver = new ResizeObserver(() => (resize(), draw()));
		resizeObserver.observe(host);
		const visibility = new IntersectionObserver(([entry]) => {
			onScreen = entry.isIntersecting;
			sync();
		});
		visibility.observe(host);
		// The theme toggle swaps tokens by class; repaint in the new colours.
		const themeObserver = new MutationObserver(() => (readColors(), draw()));
		themeObserver.observe(document.documentElement, { attributeFilter: ['class'] });
		host.addEventListener('pointermove', aim);
		host.addEventListener('pointerdown', aim);
		host.addEventListener('pointerleave', release);
		document.addEventListener('visibilitychange', sync);

		return () => {
			cancelAnimationFrame(raf);
			cancelAnimationFrame(pending);
			resizeObserver.disconnect();
			visibility.disconnect();
			themeObserver.disconnect();
			host.removeEventListener('pointermove', aim);
			host.removeEventListener('pointerdown', aim);
			host.removeEventListener('pointerleave', release);
			document.removeEventListener('visibilitychange', sync);
		};
	});
</script>

<div bind:this={container} class="relative isolate overflow-hidden {className}">
	<canvas
		bind:this={canvas}
		aria-hidden="true"
		class="pointer-events-none absolute inset-0 -z-20 size-full font-mono"
	></canvas>
	{@render children()}
</div>
