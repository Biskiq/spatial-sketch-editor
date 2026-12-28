import { describe, expect, it } from 'vitest';
import { Matrix4, OrthographicCamera, PerspectiveCamera } from 'three';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { transportMeter } from '$lib/render/skylight/bounce-d1';
import type { MemoryLedger } from '$lib/render/diffuse/memory';
import {
	COARSE_CAPACITY,
	layoutFromDirectory,
	makeSurfaceDirectory,
	makeSurfaceLayout,
	MAX_COARSE_LEVEL,
	TILE_SAMPLES,
	type SurfaceTile,
} from '$lib/render/skylight/surface-layout';
import {
	createSurfaceResidency,
	editFootprint,
	projectedPixels,
	residencyView,
	triangleKeys,
	type ResidencyView,
} from '$lib/render/skylight/surface-residency';
import type { SurfaceSnapshot, SurfaceTriangle } from '$lib/render/skylight/surface-meshes';
import type { Vec3 } from '$lib/render/atmosphere/types';

/** A wall of `width` × `height` metres at z = `z`, facing +z, as two triangles. */
function wall(x: number, z: number, width: number, height: number): SurfaceTriangle[] {
	const a: Vec3 = [x, 0, z];
	const b: Vec3 = [x + width, 0, z];
	const c: Vec3 = [x, height, z];
	const d: Vec3 = [x + width, height, z];
	return [
		{ a, b, c, coverage: null },
		{ a: c, b, c: d, coverage: null },
	];
}

function snapshot(walls: SurfaceTriangle[][]): SurfaceSnapshot {
	const triangles: SurfaceTriangle[] = [];
	const meshes = walls.map((tris, index) => {
		const first = triangles.length;
		triangles.push(...tris);
		return {
			index,
			key: `occurrence-${index}`,
			charts: tris.map((_, k) => ({ triangle: first + k, side: 1 as const })),
		};
	});
	return { triangles, meshes, provisional: 0 };
}

function viewOf(position: Vec3, target: Vec3, height = 800): ResidencyView {
	const camera = new PerspectiveCamera(60, 1.5, 0.1, 500);
	camera.position.set(...position);
	camera.lookAt(...target);
	camera.updateMatrixWorld(true);
	const viewProjection = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
	return residencyView(position, camera.projectionMatrix.elements, viewProjection.elements, height);
}

describe('I2 optical capacity admission', () => {
	it('reserves before dispatch, refuses pressure without charging and returns every byte on release', () => {
		const capacity = createOpticalCapacity({ gpu: 100, cpu: 200 });
		const first = capacity.reserve('lf-surface', { gpu: 60, cpu: 100 })!;
		expect(capacity.reserve('g4-photons', { gpu: 50, cpu: 10 })).toBeNull();
		expect(capacity.stats()).toMatchObject({ used: { gpu: 60, cpu: 100 }, refusals: 1, leases: 1 });
		const second = capacity.reserve('g4-photons', { gpu: 40, cpu: 100 })!;
		expect(first.resize({ gpu: 61, cpu: 100 })).toBe(false);
		expect(first.commit({ gpu: 70, cpu: 90 })).toBe(false); // measured overrun is charged
		expect(capacity.stats()).toMatchObject({ used: { gpu: 110, cpu: 190 }, overruns: 1 });
		first.release();
		first.release();
		second.release();
		expect(capacity.stats()).toMatchObject({ used: { gpu: 0, cpu: 0 }, peak: { gpu: 110, cpu: 200 }, leases: 0 });
	});

	it('meters D1 transport as required: a passing peak is an overrun, only retained excess sheds detail', () => {
		const capacity = createOpticalCapacity({ gpu: 100, cpu: 200 });
		const lf = capacity.reserve('lf-surface', { gpu: 10, cpu: 40 })!;
		let pressure = 0;
		const meter = transportMeter({ capacity: () => capacity, onPressure: () => (pressure++, true) });
		const memory = (peak: number, retained: number) => ({ peak, retained }) as MemoryLedger;
		meter.record(memory(190, 150)); // peak 230 > 200, retained 190 fits
		expect(pressure).toBe(0);
		expect(capacity.stats()).toMatchObject({ used: { cpu: 190 }, peak: { cpu: 230 }, overruns: 1 });
		meter.record(memory(175, 170)); // retained 210 > 200: required state stays charged, detail sheds
		expect(pressure).toBe(1);
		expect(capacity.stats()).toMatchObject({ used: { cpu: 210 }, refusals: 0 });
		lf.release();
		meter.release();
		expect(capacity.stats()).toMatchObject({ used: { gpu: 0, cpu: 0 }, leases: 0 });
	});

	it('never admits a cap above the trial budget', () => {
		const capacity = createOpticalCapacity();
		capacity.setLimits({ gpu: 2 ** 40, cpu: 16 * 2 ** 20 });
		expect(capacity.limits()).toEqual({ gpu: 64 * 2 ** 20, cpu: 16 * 2 ** 20 });
	});
});

describe('I2 eviction of what leaves later', () => {
	const setUp = () => {
		const ledger = createOpticalCapacity({ gpu: 100, cpu: 0 });
		const evicted: string[] = [];
		const leave: (() => void)[] = [];
		for (const id of ['a', 'b', 'c']) {
			const lease = ledger.reserve('links', { gpu: 30, cpu: 0 }, 'reproducible-cache')!;
			ledger.registerCache({
				id,
				owner: 'links',
				bytes: { gpu: 30, cpu: 0 },
				recomputeCostMs: 1,
				lastUsedAt: 0,
				evict() {
					evicted.push(id);
					return new Promise<void>((done) => leave.push(() => (lease.release(), done())));
				},
			});
		}
		const ask = (patient: boolean, gpu = 35) =>
			ledger.reserve('display', { gpu, cpu: 0 }, 'reproducible-cache', 1e6, patient);
		return { ledger, evicted, leave, ask };
	};

	it('evicts no more than makes the room for whoever waits for it', async () => {
		const { ledger, evicted, leave, ask } = setUp();
		expect(ledger.settled()).toBeNull();
		// Nothing is free before the device is through, and asking again takes no more.
		expect([ask(true), ask(true)]).toEqual([null, null]);
		expect(evicted).toEqual(['a']);
		expect(ledger.stats().used.gpu).toBe(90);
		const settled = ledger.settled();
		leave[0]!();
		await settled;
		expect(ledger.settled()).toBeNull();
		expect(ask(true)).not.toBeNull();
		expect(evicted).toEqual(['a']);
		// What asks for more than has left takes the next one.
		expect(ask(true, 20)).toBeNull();
		expect(evicted).toEqual(['a', 'b']);
	});

	it('takes nothing for a request that no eviction makes room for', () => {
		const { evicted, ask } = setUp();
		expect(ask(true, 101)).toBeNull();
		expect(evicted).toEqual([]);
	});
});

describe('I2 chart-tile directory', () => {
	it('keeps LF5 charts unchanged when the Hall fits, with no page for a chart already at LF5 spacing', () => {
		const small = snapshot([wall(0, 0, 3, 2.5), wall(4, 0, 2, 2)]);
		const directory = makeSurfaceDirectory(small);
		expect(directory.coarseLevel).toBe(0);
		expect(directory.tiles).toHaveLength(0);
		const layout = makeSurfaceLayout(small);
		// The field is the coarse rows it uses: 13 × 11 + 9 × 9 = 224 samples → two 128-sample rows.
		expect(layout).toMatchObject({ omitted: 0, coarseLevel: 0, capacity: 256, pages: [] });
		expect(layout.charts.map(({ width, height }) => [width, height])).toEqual([
			[13, 11],
			[9, 9],
		]);
	});

	it('coarsens the complete field instead of omitting occurrences', () => {
		// 60 walls of 4.6 × 4.6 m at LF5 spacing need 60 × 18² samples > 8,192.
		const hall = snapshot(Array.from({ length: 60 }, (_, k) => wall(5 * k, 0, 4.6, 4.6)));
		const directory = makeSurfaceDirectory(hall);
		expect(directory.omitted).toBe(0);
		expect(directory.coarseLevel).toBe(1);
		expect(directory.coarseSamples).toBeLessThanOrEqual(COARSE_CAPACITY);
		const layout = layoutFromDirectory(directory);
		expect(layout.charts).toHaveLength(60);
		// Every occurrence keeps a chart range: no mesh reads nothing.
		for (let mesh = 0; mesh < 60; mesh++) expect(layout.ranges[2 * mesh + 1]).toBe(1);
		// Each coarse 10 × 10 chart has fine pages at LF5 spacing (18 samples → 2 × 2 pages).
		expect(directory.tiles).toHaveLength(60 * 4);
	});

	it('places resident pages in their slots ahead of the parent so eviction reveals the parent', () => {
		const hall = snapshot([wall(0, 0, 12, 6)]);
		const directory = makeSurfaceDirectory(hall);
		expect(directory.coarseLevel).toBe(0);
		const [first, second] = directory.tiles;
		expect(directory.tiles.length).toBeGreaterThan(2);
		const coarse = layoutFromDirectory(directory, new Map(), 8);
		const fine = layoutFromDirectory(directory, new Map([[first!.key, 5], [second!.key, 0]]), 8);
		const region = coarse.capacity - 8 * TILE_SAMPLES;
		expect(region).toBe(384); // 18 × 18 coarse samples in whole 128-sample rows
		expect(fine.capacity).toBe(coarse.capacity);
		expect(fine.charts).toHaveLength(3);
		expect(fine.charts.slice(0, 2).map(({ offset }) => offset)).toEqual([
			region + 5 * TILE_SAMPLES,
			region,
		]);
		// The parent keeps its offset and size in both layouts.
		expect(fine.charts[2]).toMatchObject({ offset: 0, width: coarse.charts[0]!.width });
		expect(fine.pages.map(({ key, slot }) => [key, slot])).toEqual([
			[first!.key, 5],
			[second!.key, 0],
		]);
		// Pages tile the parent exactly.
		const area = directory.tiles.reduce((sum, tile) => sum + tile.area, 0);
		expect(area).toBeCloseTo(72, 6);
	});

	it('refuses nothing by sample budget even at the coarsest level', () => {
		const many = snapshot(Array.from({ length: 400 }, (_, k) => wall(5 * k, 0, 4.6, 4.6)));
		const directory = makeSurfaceDirectory(many);
		expect(directory.omitted).toBe(0);
		expect(directory.coarseLevel).toBeLessThanOrEqual(MAX_COARSE_LEVEL);
		expect(directory.coarseSamples).toBeLessThanOrEqual(COARSE_CAPACITY);
	});
});

describe('I2 fine-page residency', () => {
	// Two rooms of large walls: one in front of the camera, one behind it.
	const hall = snapshot([wall(0, 0, 12, 6), wall(80, 30, 12, 6)]);
	const directory = makeSurfaceDirectory(hall);
	const front = (tile: SurfaceTile) => tile.mesh === 0;
	const camera = viewOf([6, 3, 8], [6, 3, 0]);
	const base = { tiles: directory.tiles, edited: new Set<string>(), variance: new Map<string, number>() };

	it('chooses residency by projected need and never removes a coarse parent', () => {
		const residency = createSurfaceResidency(8);
		const plan = residency.plan({ ...base, view: camera });
		const chosen = directory.tiles.filter(({ key }) => plan.resident.has(key));
		expect(chosen.length).toBeGreaterThan(0);
		expect(chosen.every(front)).toBe(true);
		const layout = layoutFromDirectory(directory, plan.resident, residency.slots());
		// Both occurrences keep their coarse chart whatever the view.
		expect(layout.charts.length).toBe(chosen.length + 2);
		expect(layout.ranges[1]! - chosen.length).toBe(1);
		expect(layout.ranges[3]).toBe(1);
	});

	it('gives an off-camera edit footprint the remote quota', () => {
		const residency = createSurfaceResidency(8);
		const behind = directory.tiles.filter((tile) => !front(tile)).map(({ key }) => key);
		const plan = residency.plan({ ...base, view: camera, edited: new Set(behind) });
		const remote = [...plan.resident.keys()].filter((key) => behind.includes(key));
		expect(remote).toHaveLength(2); // 25 % of 8 slots
		expect(plan.stats.remote).toBe(2);
	});

	it('converges a rested view on its desired pages whatever its history', () => {
		// A close view fills the slots; the wide view still sees those pages, ranked lower.
		const live = createSurfaceResidency(4);
		const close = live.plan({ ...base, view: viewOf([1.5, 1, 2.5], [1.5, 1, 0]) });
		expect(live.commit(close)).toBe(true);
		const wide = live.plan({ ...base, view: camera });
		const fresh = createSurfaceResidency(4).plan({ ...base, view: camera });
		const keys = (plan: typeof wide) => [...plan.resident.keys()].sort();
		expect(wide.evicted.some((key) => close.resident.has(key))).toBe(true);
		expect(wide.stats.refused).toBe(0);
		expect(keys(wide)).toEqual(keys(fresh));
	});

	it('pins in-flight pages, evicts least recently used unleased pages and refuses stale products', () => {
		const residency = createSurfaceResidency(4);
		const first = residency.plan({ ...base, view: camera });
		expect(first.admitted.length).toBeGreaterThan(0);
		// While in flight, a view of the other room cannot take the pinned slots.
		const away = viewOf([86, 3, 38], [86, 3, 30]);
		const contested = residency.plan({ ...base, view: away });
		expect(contested.evicted).toEqual([]);
		expect(contested.stats.refused).toBeGreaterThan(0);
		expect(residency.commit(first)).toBe(true);
		residency.abort(contested);
		// Committed and no longer visible: recomputable detail, evicted for the new view.
		const moved = residency.plan({ ...base, view: away });
		expect(moved.evicted.length).toBeGreaterThan(0);
		expect(moved.evicted.every((key) => first.resident.has(key))).toBe(true);
		// A product built for the first plan can no longer install.
		expect(residency.current(first)).toBe(false);
		expect(residency.commit(first)).toBe(false);
		expect(residency.stats().staleRefusals).toBe(1);
	});

	it('returns every admitted slot when a plan is cancelled', () => {
		const residency = createSurfaceResidency(8);
		const plan = residency.plan({ ...base, view: camera });
		residency.abort(plan);
		expect(residency.resident().size).toBe(0);
		expect(residency.pending()).toBeNull();
	});

	it('halves optional detail under pressure keeping the most recent pages', () => {
		const residency = createSurfaceResidency(8);
		const plan = residency.plan({ ...base, view: camera });
		residency.commit(plan);
		const before = residency.resident().size;
		expect(residency.halve()).toBe(4);
		expect(residency.resident().size).toBe(Math.min(4, before));
		expect(residency.current(plan)).toBe(false);
		expect(residency.halve()).toBe(2);
		expect(residency.halve()).toBe(1);
		expect(residency.halve()).toBe(0);
		expect(residency.resident().size).toBe(0);
	});

	it('breaks equal-recency ties by slot order, not page key', () => {
		const residency = createSurfaceResidency(8);
		const plan = residency.plan({ ...base, view: camera });
		residency.commit(plan);
		// Every page of one plan shares its recency: the lower slots survive.
		const bySlot = [...residency.resident()].sort((a, b) => a[1] - b[1]).map(([key]) => key);
		residency.halve();
		expect([...residency.resident().keys()].sort()).toEqual(bySlot.slice(0, 4).sort());
	});

	it('gives no pixels to a tile behind an orthographic camera', () => {
		for (const camera of [new OrthographicCamera(-5, 5, 5, -5, 0.1, 50)]) {
			camera.position.set(0, 0, 10);
			camera.lookAt(0, 0, 0);
			camera.updateMatrixWorld(true);
			const viewProjection = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
			const view = residencyView([0, 0, 10], camera.projectionMatrix.elements, viewProjection.elements, 800);
			expect(view.orthographic).toBe(true);
			expect(projectedPixels(view, [0, 0, 0], 1)).toBeGreaterThan(0);
			expect(projectedPixels(view, [0, 0, 12], 1)).toBe(0);
		}
	});

	it('is independent of the view for an identical directory with no camera', () => {
		const residency = createSurfaceResidency(8);
		const plan = residency.plan({ ...base, view: null });
		expect(plan.resident.size).toBe(0);
	});
});

describe('I2 edit footprint', () => {
	it('marks only pages a changed triangle touches, by value, in either revision', () => {
		// Two 4.6 m walls 10 m apart, each paging; the right wall's top edge moves up 0.3 m.
		const before = snapshot([wall(0, 0, 4.6, 4.6), wall(10, 0, 4.6, 4.6)]);
		const after = snapshot([wall(0, 0, 4.6, 4.6), wall(10, 0, 4.6, 4.9)]);
		const tiles = makeSurfaceDirectory(after).tiles;
		expect(tiles.length).toBeGreaterThan(0);
		const edited = editFootprint(triangleKeys(before.triangles), after.triangles, tiles);
		const touched = tiles.filter(({ key }) => edited.has(key));
		expect(touched.length).toBeGreaterThan(0);
		expect(touched.every(({ center }) => center[0] > 9)).toBe(true);
		// A rebuilt but identical revision (new objects, same values) is no edit; no history is none.
		const rebuilt = snapshot([wall(0, 0, 4.6, 4.6), wall(10, 0, 4.6, 4.9)]);
		expect(editFootprint(triangleKeys(rebuilt.triangles), after.triangles, tiles).size).toBe(0);
		expect(editFootprint(null, after.triangles, tiles).size).toBe(0);
	});
});
