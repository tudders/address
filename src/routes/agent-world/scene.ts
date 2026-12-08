// The landing hero as a pure model: our world as an ASCII globe, and agents moving between
// addresses on arcs that lift off the surface into the machine layer above it. They arrive, work,
// leave receipts and links, and set off again. Under the pointer the world decodes into data and
// the agents there are named.
//
// Nothing here touches the DOM. `renderWorld` writes characters and styles into a grid, which keeps
// the scene unit-testable and lets `agent-world.svelte` stay a thin canvas painter.

import { ANTARCTIC_LATITUDE, CONTINENTS } from './continents';

export type Vec3 = [number, number, number];

export interface Grid {
	cols: number;
	rows: number;
	cellW: number;
	cellH: number;
}

/** Where the globe sits on screen (px) and how it is turned (radians). */
export interface View {
	cx: number;
	cy: number;
	radius: number;
	yaw: number;
	pitch: number;
}

export interface Pointer {
	x: number;
	y: number;
}

/** A cell's style is `tone << 2 | level`, where level 0-3 is how strongly it is drawn. */
export const Tone = {
	ether: 1,
	ocean: 2,
	land: 3,
	trail: 4,
	agent: 5,
	node: 6,
	label: 7,
	lens: 8,
	receipt: 9
} as const;

export const TONE_COUNT = 10;

export interface Frame {
	codes: Uint16Array;
	styles: Uint8Array;
	/** Agents inside the pointer lens, nearest first. Feed back to `stepWorld` to slow them. */
	hovered: number[];
}

export interface City {
	name: string;
	lat: number;
	lon: number;
}

export const CITIES: readonly City[] = [
	{ name: 'San Francisco', lat: 37.8, lon: -122.4 },
	{ name: 'Vancouver', lat: 49.3, lon: -123.1 },
	{ name: 'Anchorage', lat: 61.2, lon: -149.9 },
	{ name: 'Honolulu', lat: 21.3, lon: -157.8 },
	{ name: 'Mexico City', lat: 19.4, lon: -99.1 },
	{ name: 'Chicago', lat: 41.9, lon: -87.6 },
	{ name: 'Toronto', lat: 43.7, lon: -79.4 },
	{ name: 'New York', lat: 40.7, lon: -74 },
	{ name: 'Bogotá', lat: 4.6, lon: -74.1 },
	{ name: 'Lima', lat: -12, lon: -77 },
	{ name: 'Santiago', lat: -33.4, lon: -70.6 },
	{ name: 'Buenos Aires', lat: -34.6, lon: -58.4 },
	{ name: 'São Paulo', lat: -23.5, lon: -46.6 },
	{ name: 'Reykjavík', lat: 64.1, lon: -21.9 },
	{ name: 'London', lat: 51.5, lon: -0.1 },
	{ name: 'Paris', lat: 48.9, lon: 2.35 },
	{ name: 'Madrid', lat: 40.4, lon: -3.7 },
	{ name: 'Berlin', lat: 52.5, lon: 13.4 },
	{ name: 'Stockholm', lat: 59.3, lon: 18.1 },
	{ name: 'Istanbul', lat: 41, lon: 29 },
	{ name: 'Moscow', lat: 55.8, lon: 37.6 },
	{ name: 'Cairo', lat: 30, lon: 31.2 },
	{ name: 'Lagos', lat: 6.5, lon: 3.4 },
	{ name: 'Nairobi', lat: -1.3, lon: 36.8 },
	{ name: 'Cape Town', lat: -33.9, lon: 18.4 },
	{ name: 'Dubai', lat: 25.2, lon: 55.3 },
	{ name: 'Delhi', lat: 28.6, lon: 77.2 },
	{ name: 'Mumbai', lat: 19.1, lon: 72.9 },
	{ name: 'Bengaluru', lat: 13, lon: 77.6 },
	{ name: 'Bangkok', lat: 13.8, lon: 100.5 },
	{ name: 'Singapore', lat: 1.35, lon: 103.8 },
	{ name: 'Jakarta', lat: -6.2, lon: 106.8 },
	{ name: 'Hong Kong', lat: 22.3, lon: 114.2 },
	{ name: 'Shanghai', lat: 31.2, lon: 121.5 },
	{ name: 'Seoul', lat: 37.6, lon: 127 },
	{ name: 'Tokyo', lat: 35.7, lon: 139.7 },
	{ name: 'Perth', lat: -32, lon: 115.9 },
	{ name: 'Adelaide', lat: -34.9, lon: 138.6 },
	{ name: 'Melbourne', lat: -37.8, lon: 145 },
	{ name: 'Sydney', lat: -33.9, lon: 151.2 },
	{ name: 'Auckland', lat: -36.8, lon: 174.8 }
];

// prettier-ignore
const HANDLES = [
	'wren', 'juno', 'ada', 'moss', 'kite', 'iris', 'finch', 'otto', 'sage', 'nova', 'quill', 'echo',
	'tally', 'rook', 'pip', 'lark', 'ember', 'atlas', 'birch', 'cleo', 'dune', 'fern', 'gale',
	'hazel', 'indi', 'jett', 'koa', 'lumen', 'mira', 'nyx', 'opal', 'pax', 'quinn', 'reed', 'sol',
	'tess', 'umber', 'vale', 'wick', 'yarrow', 'zeno', 'bramble'
];

// prettier-ignore
const PLACES = [
	'garden-forums', 'cohort-27', 'reading-list', 'rfp-feed', 'tide-tables', 'grants', 'lab-notes',
	'school-run', 'recipes', 'directory'
];

const TASKS = [
	(p: string) => `reusing /${p}`,
	(p: string) => `linking /${p}`,
	(p: string) => `creating /${p}`,
	(p: string) => `subscribed /${p}`,
	() => 'reading an item',
	() => 'writing a receipt',
	() => 'checking a breadcrumb',
	() => 'waiting on a reply',
	() => 'budget check'
];

const NOTES = [
	(h: string, hex: string) => `✓ @${h} receipt ${hex}`,
	(h: string, hex: string, p: string) => `✓ @${h} linked /${p}`,
	(h: string, hex: string, p: string) => `✓ @${h} reused /${p}`,
	(h: string) => `✓ @${h} item delivered`,
	(h: string) => `✓ @${h} purpose met`,
	(h: string) => `✓ @${h} breadcrumb saved`
];

// What the pointer lens decodes the background into: the machine layer behind our world.
const LENS_TEXT =
	'addr.to/@juno/home goals[3] rcpt:4f2a link->/cohort-27 wake:sub item:sms breadcrumb t-42s ' +
	'budget 2.10 @wren/directory rcpt:9c1e reuse:/garden-forums ask:@ada v5 witness ok ';

const LAND_RAMP = ':-=+*#';
const HEX = '0123456789abcdef';
const SPINNER = '|/-\\';
const DEG = Math.PI / 180;
// Light from the upper left, toward the viewer.
const LIGHT: Vec3 = [-0.45, 0.55, 0.7];
const LENS_RADIUS = 130;

// --- geometry -------------------------------------------------------------------------------

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function latLonToVec(lat: number, lon: number): Vec3 {
	const la = lat * DEG;
	const lo = lon * DEG;
	return [Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo)];
}

export function vecToLatLon(v: Vec3): [number, number] {
	return [Math.asin(clamp(v[1], -1, 1)) / DEG, Math.atan2(v[0], v[2]) / DEG];
}

export function slerp(a: Vec3, b: Vec3, t: number): Vec3 {
	const omega = Math.acos(clamp(dot(a, b), -1, 1));
	if (omega < 1e-6) return [...a];
	const s = Math.sin(omega);
	const k0 = Math.sin((1 - t) * omega) / s;
	const k1 = Math.sin(t * omega) / s;
	return [a[0] * k0 + b[0] * k1, a[1] * k0 + b[1] * k1, a[2] * k0 + b[2] * k1];
}

/** A point on the arc between two surface points, lifted off the surface mid-flight. */
function arcPoint(a: Vec3, b: Vec3, t: number, height: number): Vec3 {
	const p = slerp(a, b, t);
	const lift = 1 + height * Math.sin(Math.PI * t);
	return [p[0] * lift, p[1] * lift, p[2] * lift];
}

/** World space to screen. Hidden only when behind the globe *and* inside its disc. */
export function project(v: Vec3, view: View) {
	const cy = Math.cos(view.yaw);
	const sy = Math.sin(view.yaw);
	const cp = Math.cos(view.pitch);
	const sp = Math.sin(view.pitch);
	const x1 = v[0] * cy + v[2] * sy;
	const z1 = -v[0] * sy + v[2] * cy;
	const y2 = v[1] * cp - z1 * sp;
	const z2 = v[1] * sp + z1 * cp;
	return {
		x: view.cx + view.radius * x1,
		y: view.cy - view.radius * y2,
		z: z2,
		visible: z2 >= 0 || x1 * x1 + y2 * y2 > 1
	};
}

/** Screen-space unit sphere point back to world space: the inverse of `project`'s rotation. */
function unproject(x: number, y: number, z: number, view: View): Vec3 {
	const cy = Math.cos(view.yaw);
	const sy = Math.sin(view.yaw);
	const cp = Math.cos(view.pitch);
	const sp = Math.sin(view.pitch);
	const wy = y * cp + z * sp;
	const z1 = -y * sp + z * cp;
	return [x * cy - z1 * sy, wy, x * sy + z1 * cy];
}

/** Globe placement: right of the copy on wide screens, a planet rising from the bottom on narrow ones. */
export function layoutView(width: number, height: number): Pick<View, 'cx' | 'cy' | 'radius'> {
	if (width >= 1024) {
		return { cx: width * 0.7, cy: height * 0.54, radius: Math.min(height * 0.42, width * 0.3) };
	}
	// The page reserves the bottom of the hero for this cap (see +page.svelte), so it never sits
	// under the copy.
	const radius = Math.min(width * 0.8, 340);
	return { cx: width / 2, cy: height - radius * 0.15, radius };
}

// --- land -----------------------------------------------------------------------------------

let landMask: Uint8Array | null = null;

function insideRing(lon: number, lat: number, ring: (typeof CONTINENTS)[number]) {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const [xi, yi] = ring[i];
		const [xj, yj] = ring[j];
		if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}

function buildLandMask() {
	const mask = new Uint8Array(360 * 180);
	const boxes = CONTINENTS.map((ring) => {
		const lons = ring.map(([lon]) => lon);
		const lats = ring.map(([, lat]) => lat);
		return [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
	});
	for (let y = 0; y < 180; y++) {
		const lat = 89.5 - y;
		for (let x = 0; x < 360; x++) {
			const lon = -179.5 + x;
			let land = lat < ANTARCTIC_LATITUDE;
			for (let i = 0; !land && i < CONTINENTS.length; i++) {
				const [minLon, maxLon, minLat, maxLat] = boxes[i];
				if (lon < minLon || lon > maxLon || lat < minLat || lat > maxLat) continue;
				land = insideRing(lon, lat, CONTINENTS[i]);
			}
			mask[y * 360 + x] = land ? 1 : 0;
		}
	}
	return mask;
}

export function isLand(lat: number, lon: number): boolean {
	landMask ??= buildLandMask();
	const x = Math.floor((((lon + 180) % 360) + 360) % 360);
	const y = clamp(Math.floor(90 - lat), 0, 179);
	return landMask[y * 360 + x] === 1;
}

// --- world ----------------------------------------------------------------------------------

export interface Agent {
	handle: string;
	from: number;
	to: number;
	/** Progress along the current trip, 0-1. */
	t: number;
	duration: number;
	height: number;
	/** Seconds of work left at `to` before setting off again. */
	dwell: number;
	state: 'travel' | 'work';
	task: string;
}

interface Link {
	from: number;
	to: number;
	height: number;
	age: number;
	life: number;
}

interface Note {
	city: number;
	text: string;
	age: number;
	life: number;
}

interface Pulse {
	city: number;
	age: number;
}

export interface World {
	time: number;
	agents: Agent[];
	links: Link[];
	notes: Note[];
	pulses: Pulse[];
	random: () => number;
	agentPosition(agent: Agent): Vec3;
}

const CITY_VECS: readonly Vec3[] = CITIES.map((city) => latLonToVec(city.lat, city.lon));
const PULSE_LIFE = 1.6;
const MAX_LINKS = 60;
const MAX_NOTES = 5;

function mulberry32(seed: number) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Stable per-cell noise in [0, 1). */
function hash(a: number, b: number, c = 0) {
	let h = Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 1442695041);
	h = Math.imul(h ^ (h >>> 13), 1274126177);
	h ^= h >>> 16;
	return (h >>> 0) / 4294967296;
}

const pick = <T>(random: () => number, items: readonly T[]) =>
	items[Math.floor(random() * items.length)];
const angleBetween = (a: number, b: number) =>
	Math.acos(clamp(dot(CITY_VECS[a], CITY_VECS[b]), -1, 1));

/** Mostly nearby errands, with the occasional long haul. Never antipodal: the arc is undefined. */
function pickDestination(random: () => number, from: number) {
	const weights = CITY_VECS.map((_, i) => {
		const angle = angleBetween(from, i);
		return angle < 0.12 || angle > 2.6 ? 0 : Math.exp(-angle / 0.8);
	});
	let roll = random() * weights.reduce((sum, w) => sum + w, 0);
	for (let i = 0; i < weights.length; i++) {
		roll -= weights[i];
		if (roll <= 0 && weights[i] > 0) return i;
	}
	return (from + 1) % CITIES.length;
}

function startTrip(agent: Agent, random: () => number) {
	agent.to = pickDestination(random, agent.from);
	const angle = angleBetween(agent.from, agent.to);
	agent.duration = clamp(angle / 0.42, 1.4, 7);
	agent.height = 0.04 + 0.12 * angle;
	agent.t = 0;
	agent.state = 'travel';
}

const describeTask = (random: () => number) => pick(random, TASKS)(pick(random, PLACES));

export function createWorld(seed = 1, options: { agents?: number; warmup?: number } = {}): World {
	const { agents: count = 32, warmup = 8 } = options;
	const random = mulberry32(seed);
	const agents: Agent[] = Array.from({ length: count }, (_, i) => {
		const agent: Agent = {
			handle: i < HANDLES.length ? HANDLES[i] : `${HANDLES[i % HANDLES.length]}${i}`,
			from: Math.floor(random() * CITIES.length),
			to: 0,
			t: 0,
			duration: 1,
			height: 0,
			dwell: 0,
			state: 'travel',
			task: describeTask(random)
		};
		startTrip(agent, random);
		agent.t = random();
		return agent;
	});
	const world: World = {
		time: 0,
		agents,
		links: [],
		notes: [],
		pulses: [],
		random,
		agentPosition: (agent) =>
			agent.state === 'work'
				? CITY_VECS[agent.to]
				: arcPoint(CITY_VECS[agent.from], CITY_VECS[agent.to], agent.t, agent.height)
	};
	// Start mid-story: links already drawn and agents spread across their trips.
	for (let elapsed = 0; elapsed < warmup; elapsed += 0.1) stepWorld(world, 0.1);
	return world;
}

/** Advance the world. Agents in `slowed` (the ones the reader is looking at) move at a quarter pace. */
export function stepWorld(world: World, dt: number, slowed?: ReadonlySet<number>) {
	const { random } = world;
	world.time += dt;
	world.agents.forEach((agent, i) => {
		const pace = slowed?.has(i) ? 0.25 : 1;
		if (agent.state === 'travel') {
			agent.t = Math.min(1, agent.t + (dt * pace) / agent.duration);
			if (agent.t < 1) return;
			agent.state = 'work';
			agent.dwell = 0.6 + random() * 2;
			agent.task = describeTask(random);
			world.pulses.push({ city: agent.to, age: 0 });
			world.links.push({
				from: agent.from,
				to: agent.to,
				height: agent.height,
				age: 0,
				life: 4 + random() * 4
			});
			return;
		}
		agent.dwell -= dt * pace;
		if (agent.dwell > 0) return;
		if (world.notes.length < MAX_NOTES && random() < 0.4) {
			const hex = Math.floor(random() * 0xffff)
				.toString(16)
				.padStart(4, '0');
			const text = pick(random, NOTES)(agent.handle, hex, pick(random, PLACES));
			world.notes.push({ city: agent.to, text, age: 0, life: 3.5 });
		}
		agent.from = agent.to;
		startTrip(agent, random);
	});
	const age = <T extends { age: number }>(items: T[], life: (item: T) => number) =>
		items.filter((item) => (item.age += dt) < life(item));
	world.links = age(world.links, (link) => link.life).slice(-MAX_LINKS);
	world.notes = age(world.notes, (note) => note.life);
	world.pulses = age(world.pulses, () => PULSE_LIFE);
}

// --- rendering ------------------------------------------------------------------------------

export function createFrame(grid: Grid): Frame {
	const size = grid.cols * grid.rows;
	return { codes: new Uint16Array(size), styles: new Uint8Array(size), hovered: [] };
}

const style = (tone: number, level: number) => (tone << 2) | level;

// Two orbital rings in view space: the machine layer circling our world, independent of its spin.
const ORBITS = [
	{ radius: 1.28, incline: 1.18, roll: 0.32, speed: 0.35, packets: 4 },
	{ radius: 1.52, incline: 1.32, roll: -0.42, speed: -0.22, packets: 3 }
];

export function renderWorld(
	world: World,
	grid: Grid,
	view: View,
	pointer: Pointer | null,
	frame: Frame
) {
	const { cols, rows, cellW, cellH } = grid;
	const { codes, styles } = frame;
	const time = world.time;
	codes.fill(0);
	styles.fill(0);

	const cellOf = (x: number, y: number) => {
		const c = Math.floor(x / cellW);
		const r = Math.floor(y / cellH);
		return c < 0 || r < 0 || c >= cols || r >= rows ? -1 : r * cols + c;
	};
	const putAt = (index: number, char: string, cellStyle: number) => {
		if (index < 0) return;
		codes[index] = char.charCodeAt(0);
		styles[index] = cellStyle;
	};
	const put = (x: number, y: number, char: string, cellStyle: number) =>
		putAt(cellOf(x, y), char, cellStyle);
	const writeText = (col: number, row: number, text: string, cellStyle: number) => {
		if (row < 0 || row >= rows) return;
		for (let i = 0; i < text.length; i++) {
			const c = col + i;
			if (c < 0 || c >= cols) continue;
			const index = row * cols + c;
			// Spaces clear the cell so a label reads cleanly over the globe.
			codes[index] = text[i] === ' ' ? 0 : text.charCodeAt(i);
			styles[index] = cellStyle;
		}
	};
	const pointerDistance = (x: number, y: number) =>
		pointer ? Math.hypot(x - pointer.x, y - pointer.y) : Infinity;
	const inLens = (x: number, y: number) => pointerDistance(x, y) < LENS_RADIUS;

	// 1. The ether, the atmosphere, and our world.
	const radius = view.radius;
	for (let r = 0; r < rows; r++) {
		const py = (r + 0.5) * cellH;
		const ny = (view.cy - py) / radius;
		for (let c = 0; c < cols; c++) {
			const px = (c + 0.5) * cellW;
			const nx = (px - view.cx) / radius;
			const rr = nx * nx + ny * ny;
			const index = r * cols + c;
			if (rr > 1) {
				const noise = hash(c, r);
				if (rr < 1.21 && hash(c, r, 1) < 0.3 * (1.21 - rr) * 4) {
					putAt(index, '.', style(Tone.ether, 1));
				} else if (noise < 0.028) {
					const flicker = hash(c, r, Math.floor(time * 0.8 + noise * 977));
					putAt(
						index,
						flicker < 0.12 ? HEX[Math.floor(flicker * 133) % 16] : '·',
						style(Tone.ether, 0)
					);
				}
				continue;
			}
			const nz = Math.sqrt(1 - rr);
			const [lat, lon] = vecToLatLon(unproject(nx, ny, nz, view));
			const light = Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
			const lensed = inLens(px, py);
			if (isLand(lat, lon)) {
				if (lensed) {
					const bit = hash(Math.floor(lat * 2), Math.floor(lon * 2), Math.floor(time * 3));
					putAt(index, bit < 0.5 ? '0' : '1', style(Tone.land, 3));
					continue;
				}
				// Texture is pinned to the ground so it turns with the globe; light only sets opacity,
				// which shades correctly on both a light and a dark page.
				const grain = hash(Math.floor(lat * 1.5), Math.floor(lon * 1.5), 2);
				const char = LAND_RAMP[Math.floor(grain * LAND_RAMP.length)];
				putAt(
					index,
					char,
					style(Tone.land, light > 0.7 ? 3 : light > 0.45 ? 2 : light > 0.2 ? 1 : 0)
				);
				continue;
			}
			const latMod = ((lat % 15) + 15) % 15;
			const lonMod = ((lon % 15) + 15) % 15;
			const lonTolerance = 0.6 / Math.max(Math.cos(lat * DEG), 0.2);
			const graticule =
				latMod < 0.6 || latMod > 14.4 || lonMod < lonTolerance || lonMod > 15 - lonTolerance;
			// The rim and a halftone sea, shaded by the light, are what make the disc read as a sphere.
			const rim = (1 - Math.sqrt(rr)) * radius < cellW;
			const level = lensed ? 3 : light > 0.75 ? 2 : light > 0.4 ? 1 : 0;
			if (rim) putAt(index, '·', style(Tone.ocean, 3));
			else if (graticule) putAt(index, '·', style(Tone.ocean, Math.min(3, level + 1)));
			else if (lensed && hash(c, r, 3) < 0.3) putAt(index, '~', style(Tone.ocean, level));
			else if ((c + r) % 2 === 0) putAt(index, '·', style(Tone.ocean, level));
		}
	}

	// 2. Orbits and their packets.
	const toScreen = (p: Vec3) => ({
		x: view.cx + radius * p[0],
		y: view.cy - radius * p[1],
		hidden: p[2] < 0 && p[0] * p[0] + p[1] * p[1] < 1
	});
	for (const orbit of ORBITS) {
		const ci = Math.cos(orbit.incline);
		const si = Math.sin(orbit.incline);
		const cr = Math.cos(orbit.roll);
		const sr = Math.sin(orbit.roll);
		const at = (theta: number) => {
			const x = Math.cos(theta) * orbit.radius;
			const z0 = Math.sin(theta) * orbit.radius;
			const y = -z0 * si;
			const z = z0 * ci;
			return toScreen([x * cr - y * sr, x * sr + y * cr, z]);
		};
		const samples = Math.ceil((2 * Math.PI * orbit.radius * radius) / (cellW * 2.4));
		for (let i = 0; i < samples; i++) {
			const p = at((i / samples) * 2 * Math.PI);
			const index = cellOf(p.x, p.y);
			if (!p.hidden && index >= 0 && codes[index] === 0) putAt(index, '·', style(Tone.ether, 1));
		}
		for (let k = 0; k < orbit.packets; k++) {
			const theta = time * orbit.speed + (k / orbit.packets) * 2 * Math.PI;
			for (let tail = 3; tail >= 0; tail--) {
				const p = at(theta - Math.sign(orbit.speed) * tail * 0.025);
				if (!p.hidden) put(p.x, p.y, tail === 0 ? '•' : '·', style(Tone.node, tail === 0 ? 3 : 1));
			}
		}
	}

	// 3. Links agents have made recently: dotted arcs fading out.
	for (const link of world.links) {
		const a = CITY_VECS[link.from];
		const b = CITY_VECS[link.to];
		const fade = 1 - link.age / link.life;
		const samples = Math.max(
			8,
			Math.ceil((angleBetween(link.from, link.to) * radius) / (cellW * 1.6))
		);
		for (let i = 0; i <= samples; i++) {
			const p = project(arcPoint(a, b, i / samples, link.height), view);
			if (p.visible) put(p.x, p.y, '.', style(Tone.trail, fade > 0.5 ? 1 : 0));
		}
	}

	// 4. Addresses, and the pulse when an agent arrives at one.
	const cityScreens = CITY_VECS.map((v) => project(v, view));
	for (const p of cityScreens) if (p.z > 0.02) put(p.x, p.y, 'o', style(Tone.node, 1));
	for (const pulse of world.pulses) {
		const p = cityScreens[pulse.city];
		if (p.z <= 0.02) continue;
		const fade = 1 - pulse.age / PULSE_LIFE;
		const ring = 6 + pulse.age * 38;
		for (let k = 0; k < 18; k++) {
			const angle = (k / 18) * 2 * Math.PI;
			put(
				p.x + Math.cos(angle) * ring,
				p.y + Math.sin(angle) * ring * 0.8,
				'·',
				style(Tone.node, fade > 0.5 ? 2 : 1)
			);
		}
	}

	// 5. Agents: an @ with a trail when travelling, a busy address and spinner when working.
	const candidates: { index: number; distance: number; x: number; y: number }[] = [];
	world.agents.forEach((agent, i) => {
		if (agent.state === 'work') {
			const p = cityScreens[agent.to];
			if (p.z <= 0.02) return;
			put(p.x, p.y, 'O', style(Tone.node, 3));
			put(p.x + cellW, p.y, SPINNER[Math.floor(time * 8 + i) % 4], style(Tone.agent, 3));
			const distance = pointerDistance(p.x, p.y);
			if (distance < LENS_RADIUS) candidates.push({ index: i, distance, x: p.x, y: p.y });
			return;
		}
		const a = CITY_VECS[agent.from];
		const b = CITY_VECS[agent.to];
		for (let k = 9; k >= 0; k--) {
			const t = agent.t - (k * 0.06) / agent.duration;
			if (t < 0) continue;
			const p = project(arcPoint(a, b, t, agent.height), view);
			if (!p.visible) continue;
			if (k === 0) {
				put(p.x, p.y, '@', style(Tone.agent, 3));
				const distance = pointerDistance(p.x, p.y);
				if (distance < LENS_RADIUS) candidates.push({ index: i, distance, x: p.x, y: p.y });
			} else {
				put(
					p.x,
					p.y,
					k < 3 ? '*' : k < 6 ? '+' : '·',
					style(Tone.trail, k < 3 ? 3 : k < 6 ? 2 : 1)
				);
			}
		}
	});

	// 6. Receipts and links announced at the address where they happened.
	for (const note of world.notes) {
		const p = cityScreens[note.city];
		if (p.z <= 0.02) continue;
		const fade = 1 - note.age / note.life;
		const level = fade > 0.6 ? 3 : fade > 0.3 ? 2 : 1;
		const col = Math.floor(p.x / cellW) + 2;
		const row = Math.floor(p.y / cellH) - 1;
		writeText(col, row, note.text, style(Tone.label, level));
		writeText(col, row, note.text[0], style(Tone.receipt, level));
	}

	// 7. The lens decodes the empty ether around the pointer into the machine layer.
	if (pointer) {
		const r0 = Math.max(0, Math.floor((pointer.y - LENS_RADIUS) / cellH));
		const r1 = Math.min(rows - 1, Math.floor((pointer.y + LENS_RADIUS) / cellH));
		const c0 = Math.max(0, Math.floor((pointer.x - LENS_RADIUS) / cellW));
		const c1 = Math.min(cols - 1, Math.floor((pointer.x + LENS_RADIUS) / cellW));
		const scroll = Math.floor(time * 5);
		for (let r = r0; r <= r1; r++) {
			for (let c = c0; c <= c1; c++) {
				const index = r * cols + c;
				if (codes[index] !== 0 && styles[index] >> 2 !== Tone.ether) continue;
				// Only the space around the globe decodes; our world keeps its own lens treatment.
				const gx = ((c + 0.5) * cellW - view.cx) / radius;
				const gy = ((r + 0.5) * cellH - view.cy) / radius;
				if (gx * gx + gy * gy <= 1) continue;
				const d =
					Math.hypot((c + 0.5) * cellW - pointer.x, (r + 0.5) * cellH - pointer.y) / LENS_RADIUS;
				if (d >= 1) continue;
				const char = LENS_TEXT[(c + r * 13 + scroll) % LENS_TEXT.length];
				if (char === ' ') codes[index] = 0;
				else putAt(index, char, style(Tone.lens, d < 0.5 ? 2 : d < 0.8 ? 1 : 0));
			}
		}
	}

	// 8. Name the agents under the pointer: where they are going, or what they are doing.
	candidates.sort((a, b) => a.distance - b.distance);
	frame.hovered = candidates.map((candidate) => candidate.index);
	for (const candidate of candidates.slice(0, 3)) {
		const agent = world.agents[candidate.index];
		const text =
			agent.state === 'travel'
				? `@${agent.handle} → ${CITIES[agent.to].name}`
				: `@${agent.handle} · ${agent.task}`;
		const col = Math.floor(candidate.x / cellW);
		const row = Math.floor(candidate.y / cellH);
		const start = col + 2 + text.length <= cols ? col + 2 : col - 2 - text.length;
		writeText(start - 1, row, ` ${text} `, style(Tone.label, 3));
	}
}
