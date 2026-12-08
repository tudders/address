import { describe, expect, it } from 'vitest';
import {
	CITIES,
	Tone,
	createFrame,
	createWorld,
	isLand,
	latLonToVec,
	layoutView,
	project,
	renderWorld,
	slerp,
	stepWorld,
	vecToLatLon,
	type Grid,
	type View
} from './scene';

const grid: Grid = { cols: 160, rows: 60, cellW: 8, cellH: 15 };
const width = grid.cols * grid.cellW;
const height = grid.rows * grid.cellH;
const view: View = { cx: width / 2, cy: height / 2, radius: 360, yaw: 0, pitch: 0 };

const charAt = (frame: ReturnType<typeof createFrame>, col: number, row: number) =>
	String.fromCharCode(frame.codes[row * grid.cols + col]);
const toneAt = (frame: ReturnType<typeof createFrame>, col: number, row: number) =>
	frame.styles[row * grid.cols + col] >> 2;
const rowText = (frame: ReturnType<typeof createFrame>, row: number) =>
	Array.from(frame.codes.subarray(row * grid.cols, (row + 1) * grid.cols), (code) =>
		code ? String.fromCharCode(code) : ' '
	).join('');

describe('sphere geometry', () => {
	it('round-trips latitude and longitude through a unit vector', () => {
		const [lat, lon] = vecToLatLon(latLonToVec(-34.9, 138.6));
		expect(lat).toBeCloseTo(-34.9, 6);
		expect(lon).toBeCloseTo(138.6, 6);
	});

	it('interpolates along the great circle, staying on the sphere', () => {
		const a = latLonToVec(51.5, -0.1);
		const b = latLonToVec(35.7, 139.7);
		expect(slerp(a, b, 0)).toEqual(a);
		const mid = slerp(a, b, 0.5);
		expect(Math.hypot(...mid)).toBeCloseTo(1, 9);
		const end = slerp(a, b, 1);
		end.forEach((value, i) => expect(value).toBeCloseTo(b[i], 9));
	});

	it('hides points on the far side of the globe but not ones lifted past its edge', () => {
		expect(project(latLonToVec(0, 0), view).visible).toBe(true);
		expect(project(latLonToVec(0, 180), view).visible).toBe(false);
		const lifted = latLonToVec(0, 100).map((v) => v * 1.4) as [number, number, number];
		expect(project(lifted, view).visible).toBe(true);
	});
});

describe('land mask', () => {
	it('knows land from ocean at a few well-known places', () => {
		expect(isLand(51.5, -0.1)).toBe(true); // London
		expect(isLand(-33.9, 151.2)).toBe(true); // Sydney
		expect(isLand(2, 22)).toBe(true); // Central Africa
		expect(isLand(40, -100)).toBe(true); // Kansas
		expect(isLand(-34.9, 138.6)).toBe(true); // Adelaide
		expect(isLand(30, -40)).toBe(false); // mid-Atlantic
		expect(isLand(-10, -140)).toBe(false); // South Pacific
	});
});

describe('layoutView', () => {
	it('sits the globe right of the copy on wide screens and rising from the bottom on phones', () => {
		const wide = layoutView(1440, 900);
		expect(wide.cx).toBeGreaterThan(1440 / 2);
		expect(wide.radius * 2).toBeLessThan(900);
		const phone = layoutView(390, 844);
		expect(phone.cx).toBeCloseTo(195, 0);
		expect(phone.cy + phone.radius).toBeGreaterThan(844);
	});
});

describe('world', () => {
	it('is deterministic for a seed', () => {
		const a = createWorld(7);
		const b = createWorld(7);
		stepWorld(a, 3);
		stepWorld(b, 3);
		expect(a.agents.map((agent) => [agent.from, agent.to, agent.t])).toEqual(
			b.agents.map((agent) => [agent.from, agent.to, agent.t])
		);
	});

	it('keeps agents busy: they arrive, leave a receipt or link, and set off again', () => {
		const world = createWorld(3, { agents: 12, warmup: 0 });
		const origins = world.agents.map((agent) => agent.from);
		for (let i = 0; i < 200; i++) stepWorld(world, 0.1);
		expect(world.links.length).toBeGreaterThan(0);
		const movedOn = world.agents.filter((agent, i) => agent.from !== origins[i]).length;
		expect(movedOn).toBeGreaterThan(world.agents.length / 2);
		world.agents.forEach((agent) => {
			expect(agent.t).toBeGreaterThanOrEqual(0);
			expect(agent.t).toBeLessThanOrEqual(1);
			expect(agent.from).not.toBe(agent.to);
		});
	});

	it('slows agents the reader is looking at', () => {
		const looked = createWorld(5, { agents: 1, warmup: 0 });
		const ignored = createWorld(5, { agents: 1, warmup: 0 });
		looked.agents[0].state = ignored.agents[0].state = 'travel';
		looked.agents[0].t = ignored.agents[0].t = 0.1;
		stepWorld(looked, 0.2, new Set([0]));
		stepWorld(ignored, 0.2);
		expect(looked.agents[0].t).toBeLessThan(ignored.agents[0].t);
	});
});

describe('renderWorld', () => {
	it('draws the globe at the centre and leaves most of the far corner empty', () => {
		const world = createWorld(1, { agents: 0, warmup: 0 });
		const frame = createFrame(grid);
		renderWorld(world, grid, view, null, frame);
		const centre = toneAt(frame, grid.cols / 2, grid.rows / 2);
		expect([Tone.land, Tone.ocean, 0]).toContain(centre);
		let globeCells = 0;
		for (let r = 20; r < 40; r++)
			for (let c = 60; c < 100; c++) if (frame.codes[r * grid.cols + c]) globeCells++;
		expect(globeCells).toBeGreaterThan(100);
		let cornerCells = 0;
		for (let r = 0; r < 6; r++)
			for (let c = 0; c < 12; c++) if (frame.codes[r * grid.cols + c]) cornerCells++;
		expect(cornerCells).toBeLessThan(20);
	});

	it('draws a travelling agent as an @ where it is', () => {
		const world = createWorld(2, { agents: 1, warmup: 0 });
		const agent = world.agents[0];
		// London to Lagos crosses the face of the globe at yaw 0.
		agent.from = CITIES.findIndex((city) => city.name === 'London');
		agent.to = CITIES.findIndex((city) => city.name === 'Lagos');
		agent.state = 'travel';
		agent.t = 0.5;
		agent.height = 0.1;
		const frame = createFrame(grid);
		renderWorld(world, grid, view, null, frame);
		const at = project(world.agentPosition(agent), view);
		const col = Math.floor(at.x / grid.cellW);
		const row = Math.floor(at.y / grid.cellH);
		expect(charAt(frame, col, row)).toBe('@');
		expect(toneAt(frame, col, row)).toBe(Tone.agent);
	});

	it('names the agents under the pointer and reports them as hovered', () => {
		const world = createWorld(2, { agents: 1, warmup: 0 });
		const agent = world.agents[0];
		agent.from = CITIES.findIndex((city) => city.name === 'London');
		agent.to = CITIES.findIndex((city) => city.name === 'Lagos');
		agent.state = 'travel';
		agent.t = 0.5;
		const at = project(world.agentPosition(agent), view);
		const frame = createFrame(grid);
		renderWorld(world, grid, view, { x: at.x, y: at.y }, frame);
		expect(frame.hovered).toEqual([0]);
		const row = Math.floor(at.y / grid.cellH);
		expect(rowText(frame, row)).toContain(`@${agent.handle}`);
		expect(rowText(frame, row)).toContain('Lagos');
	});
});
