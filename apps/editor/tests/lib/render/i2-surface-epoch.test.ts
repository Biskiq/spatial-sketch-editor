import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Group, Matrix4, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry } from 'three';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { acquireSurfaceVisibility, type SurfaceTraceRequest } from '$lib/render/skylight/surface-field';
import { createSurfaceEpoch, surfaceFieldBytes } from '$lib/render/skylight/surface-epoch';
import { MAX_COARSE_LEVEL, surfaceTextureRows, TILE_SAMPLES } from '$lib/render/skylight/surface-layout';
import { residencyView } from '$lib/render/skylight/surface-residency';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { TraceWorker } from '../../e2e/i2-qualification/trace-worker';

/** A 12 × 6 × 12 m room of inward-facing walls and a floor: every wall pages. */
function hall() {
	const group = new Group();
	const material = new MeshStandardMaterial();
	const wall = (rotation: number, position: Vec3) => {
		const mesh = new Mesh(new PlaneGeometry(12, 6), material);
		mesh.rotation.y = rotation;
		mesh.position.set(...position);
		group.add(mesh);
	};
	wall(0, [0, 3, -6]);
	wall(Math.PI, [0, 3, 6]);
	wall(Math.PI / 2, [-6, 3, 0]);
	wall(-Math.PI / 2, [6, 3, 0]);
	const floor = new Mesh(new PlaneGeometry(12, 12), material);
	floor.rotation.x = -Math.PI / 2;
	group.add(floor);
	group.updateMatrixWorld(true);
	return group;
}

function viewOf(position: Vec3, target: Vec3) {
	const camera = new PerspectiveCamera(60, 1.5, 0.1, 100);
	camera.position.set(...position);
	camera.lookAt(...target);
	camera.updateMatrixWorld(true);
	const vp = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
	return residencyView(position, camera.projectionMatrix.elements, vp.elements, 800);
}

const signal = () => new AbortController().signal;

beforeEach(() => {
	TraceWorker.reset();
	vi.stubGlobal('Worker', TraceWorker);
});
afterEach(() => vi.unstubAllGlobals());

describe('I2 surface epoch: residency in production', () => {
	it('reserves the field before tracing, installs atomically and keeps one prior field', async () => {
		const capacity = createOpticalCapacity();
		const epoch = createSurfaceEpoch({ paging: true, capacity: () => capacity });
		const roots = [hall()];
		expect(await epoch.prepare(roots, signal())).toBe(true);
		const first = epoch.visibility()!;
		// No camera yet: the complete coarse field, every wall charted, no page.
		expect(first.pages).toHaveLength(0);
		expect(first.omitted).toBe(0);
		const reserved = capacity.stats().used;
		expect(reserved.gpu).toBe(surfaceFieldBytes(first.capacity, first.samples, false).reserve.gpu);
		epoch.installed();
		const resident = capacity.stats().used;
		expect(resident.gpu).toBe(surfaceFieldBytes(first.capacity, first.samples, false).resident.gpu);
		// The camera rests facing the north wall: pages are planned for it.
		expect(epoch.setView(viewOf([0, 3, 4], [0, 3, -6]))).toBe(true);
		expect(epoch.wantsPlan()).toBe(true);
		expect(await epoch.prepare(roots, signal())).toBe(true);
		const second = epoch.visibility()!;
		expect(second.pages.length).toBeGreaterThan(0);
		// Old and new fields coexist until install; then only the new one is charged.
		expect(capacity.stats().leases).toBe(2);
		epoch.installed();
		expect(capacity.stats().leases).toBe(1);
		expect(capacity.stats().peak.gpu).toBeGreaterThan(capacity.stats().used.gpu);
		// Coarse charts reused their escape bits; only the new pages were traced.
		const pageSamples = second.pages.reduce((sum, { chart }) => sum + second.charts[chart]!.width * second.charts[chart]!.height, 0);
		expect(pageSamples).toBeLessThanOrEqual(second.pages.length * TILE_SAMPLES);
		expect(epoch.stats()).toMatchObject({ reused: first.samples, traced: pageSamples });
		const last = TraceWorker.requests.at(-1)!;
		const fresh = acquireSurfaceVisibility(last.snapshot, {
			layout: structuredClone(last.layout),
			hits: false,
		});
		expect(Array.from(second.escaped)).toEqual(Array.from(fresh.escaped));
	}, 30_000);

	it('keeps the physical problem identical whatever the view', async () => {
		const epoch = createSurfaceEpoch({ paging: true, capacity: () => createOpticalCapacity() });
		const roots = [hall()];
		await epoch.prepare(roots, signal());
		epoch.installed();
		epoch.setView(viewOf([0, 3, 4], [0, 3, -6]));
		await epoch.prepare(roots, signal());
		epoch.installed();
		epoch.setView(viewOf([0, 3, -4], [0, 3, 6]));
		await epoch.prepare(roots, signal());
		const [none, north, south] = TraceWorker.requests.filter(({ part }) => part!.index === 0);
		// Every trace sees the same triangles: the view never removes a blocker.
		expect(north!.snapshot).toEqual(none!.snapshot);
		expect(south!.snapshot).toEqual(none!.snapshot);
		// And every occurrence keeps its coarse chart.
		const coarse = (request: SurfaceTraceRequest) =>
			request.layout!.charts.filter(({ key }) => key!.includes('|c')).map(({ key, offset }) => [key, offset]);
		expect(coarse(north!)).toEqual(coarse(none!));
		expect(coarse(south!)).toEqual(coarse(none!));
		const pages = (request: SurfaceTraceRequest) => new Set(request.layout!.pages.map(({ key }) => key));
		expect([...pages(south!)].some((key) => !pages(north!).has(key))).toBe(true);
	});

	it('halves fine detail under pressure, then falls back to a coarser complete field, never to none', async () => {
		const roots = [hall()];
		const probe = createSurfaceEpoch({ paging: true, capacity: () => createOpticalCapacity() });
		await probe.prepare(roots, signal());
		const coarse = probe.visibility()!;
		// No camera: no page is traced, so only the slot count changes the reservation.
		const coarseRegion = coarse.capacity - 64 * TILE_SAMPLES;
		const at = (slots: number) => surfaceFieldBytes(coarseRegion + slots * TILE_SAMPLES, coarse.samples, false).reserve;
		// Room for the coarse field plus 16 slots: 64 → 32 → 16.
		const capacity = createOpticalCapacity({ gpu: at(16).gpu, cpu: 2 ** 30 });
		const epoch = createSurfaceEpoch({ paging: true, capacity: () => capacity });
		expect(await epoch.prepare(roots, signal())).toBe(true);
		expect(epoch.approximation()).toMatchObject({ fineSlots: 16, halvings: 2, coarseLevel: 0, requiredOverrun: false });
		// A device whose largest texture is shorter than the 64-slot field: refused like bytes.
		const side = surfaceTextureRows(coarseRegion + 16 * TILE_SAMPLES);
		const short = createSurfaceEpoch({ paging: true, capacity: () => createOpticalCapacity(), maxTextureSide: () => side });
		expect(await short.prepare(roots, signal())).toBe(true);
		expect(short.approximation()).toMatchObject({ fineSlots: 16, halvings: 2, coarseLevel: 0 });
		expect(surfaceTextureRows(short.visibility()!.capacity)).toBeLessThanOrEqual(side);
		// Not even the coarsest complete field fits the device's texture side: no field is staged.
		const ledger = createOpticalCapacity();
		const tiny = createSurfaceEpoch({ paging: true, capacity: () => ledger, maxTextureSide: () => 1 });
		expect(await tiny.prepare(roots, signal())).toBe(false);
		expect(tiny.visibility()).toBeUndefined();
		expect(ledger.stats()).toMatchObject({ leases: 0, overruns: 0 });
		// Below the level-0 coarse field: every slot goes, then the field coarsens.
		const tight = createOpticalCapacity({ gpu: at(0).gpu - 1, cpu: 2 ** 30 });
		const coarser = createSurfaceEpoch({ paging: true, capacity: () => tight });
		expect(await coarser.prepare(roots, signal())).toBe(true);
		const approximation = coarser.approximation();
		expect(approximation.fineSlots).toBe(0);
		expect(approximation.coarseLevel).toBeGreaterThan(0);
		expect(coarser.visibility()!.omitted).toBe(0);
		expect(coarser.visibility()!.charts).toHaveLength(coarse.charts.length);
		// Nothing fits: the coarsest complete field is still charged, as required coverage.
		const none = createOpticalCapacity({ gpu: 1, cpu: 2 ** 30 });
		const floor = createSurfaceEpoch({ paging: true, capacity: () => none });
		expect(await floor.prepare(roots, signal())).toBe(true);
		expect(floor.approximation()).toMatchObject({ fineSlots: 0, coarseLevel: MAX_COARSE_LEVEL, requiredOverrun: true });
		expect(floor.visibility()!.omitted).toBe(0);
		expect(floor.visibility()!.charts).toHaveLength(coarse.charts.length);
		floor.installed();
		expect(floor.isProvisional()).toBe(false);
		expect(none.stats()).toMatchObject({ leases: 1, overruns: 1 });
		expect(none.stats().used.gpu).toBeGreaterThan(1);
		// No optional reservation fits beside it.
		expect(none.reserve('lf-surface', { gpu: 1, cpu: 0 })).toBeNull();
		// The coarsest field reached after refusals but within the limit is no overrun.
		const last = floor.visibility()!;
		const exact = createOpticalCapacity({ gpu: surfaceFieldBytes(last.capacity, last.samples, false).reserve.gpu, cpu: 2 ** 30 });
		const fitted = createSurfaceEpoch({ paging: true, capacity: () => exact });
		expect(await fitted.prepare(roots, signal())).toBe(true);
		expect(fitted.approximation()).toMatchObject({ fineSlots: 0, coarseLevel: MAX_COARSE_LEVEL, requiredOverrun: false });
		expect(exact.stats().overruns).toBe(0);
	});

	it('replans the view at rest beside the installed field without shedding slots', async () => {
		const roots = [hall()];
		const probe = createSurfaceEpoch({ paging: true, capacity: () => createOpticalCapacity() });
		await probe.prepare(roots, signal());
		probe.installed();
		probe.setView(viewOf([0, 3, 4], [0, 3, -6]));
		await probe.prepare(roots, signal());
		const paged = probe.visibility()!;
		// Room for one installed field and the traced part of its replacement, not two whole fields.
		const resident = surfaceFieldBytes(paged.capacity, paged.samples, false).resident;
		const replan = surfaceFieldBytes(paged.capacity, paged.samples, false, true).reserve;
		const whole = surfaceFieldBytes(paged.capacity, paged.samples, false).reserve;
		// Short of two whole fields, which staging a whole replacement beside the installed one needs.
		const cpu = resident.cpu + whole.cpu - 1;
		expect(replan.cpu).toBeLessThan(whole.cpu / 2);
		const capacity = createOpticalCapacity({ gpu: 2 * resident.gpu, cpu });
		const epoch = createSurfaceEpoch({ paging: true, capacity: () => capacity });
		await epoch.prepare(roots, signal());
		epoch.installed();
		for (const view of [viewOf([0, 3, 4], [0, 3, -6]), viewOf([0, 3, -4], [0, 3, 6])]) {
			expect(epoch.setView(view)).toBe(true);
			expect(await epoch.prepare(roots, signal())).toBe(true);
				expect(capacity.stats().leases).toBe(2);
			epoch.installed();
			expect(epoch.approximation()).toMatchObject({ fineSlots: 64, halvings: 0, coarsened: 0 });
			expect(epoch.visibility()!.pages.length).toBeGreaterThan(0);
		}
		expect(capacity.stats()).toMatchObject({ refusals: 0, overruns: 0, leases: 1 });
	}, 30_000);

	it('cancels a large replacement mid-trace: every reservation and slot returns, the coarse field stays', async () => {
		const capacity = createOpticalCapacity();
		const epoch = createSurfaceEpoch({ paging: true, capacity: () => capacity });
		const roots = [hall()];
		await epoch.prepare(roots, signal());
		epoch.installed();
		const before = capacity.stats().used;
		epoch.setView(viewOf([0, 3, 4], [0, 3, -6]));
		TraceWorker.hold = true;
		const controller = new AbortController();
		const replacement = epoch.prepare(roots, controller.signal);
		await Promise.resolve();
		await Promise.resolve();
		expect(TraceWorker.held.length).toBeGreaterThan(0);
		expect(capacity.stats().used.cpu).toBeGreaterThan(before.cpu);
		// Mid-trace, every read shows the installed field (the staged one has none yet).
		expect(epoch.visibility()!.pages).toHaveLength(0);
		expect(epoch.isProvisional()).toBe(false);
		expect(epoch.stats().charts).toBeGreaterThan(0);
		controller.abort();
		await expect(replacement).rejects.toBeDefined();
		expect(TraceWorker.held.every((worker) => worker.terminated)).toBe(true);
		expect(capacity.stats().used).toEqual(before);
		expect(epoch.stats().residency.resident).toBe(0);
		expect(epoch.visibility()!.pages).toHaveLength(0);
		expect(epoch.visibility()!.omitted).toBe(0);
		// The cancelled plan is owed: the next build prepares it again, never stays at the old field.
		TraceWorker.hold = false;
		await expect(epoch.prepare(roots, signal())).resolves.toBe(true);
		epoch.installed();
		expect(epoch.visibility()!.pages.length).toBeGreaterThan(0);
	});

	it('prepares again after a cancelled first build: the field is never left absent', async () => {
		const capacity = createOpticalCapacity();
		const epoch = createSurfaceEpoch({ paging: true, capacity: () => capacity });
		const roots = [hall()];
		TraceWorker.hold = true;
		const controller = new AbortController();
		const held = TraceWorker.held.length;
		const first = epoch.prepare(roots, controller.signal);
		while (TraceWorker.held.length === held) await new Promise((r) => setTimeout(r, 0));
		controller.abort();
		await expect(first).rejects.toBeDefined();
		epoch.abandon();
		expect(epoch.stats().charts).toBe(0);
		expect(capacity.stats().leases).toBe(0);
		TraceWorker.hold = false;
		await expect(epoch.prepare(roots, signal())).resolves.toBe(true);
		epoch.installed();
		expect(epoch.stats().charts).toBeGreaterThan(0);
		expect(epoch.isProvisional()).toBe(false);
	});

	it('recovers the full budget on the next epoch after pressure', async () => {
		const roots = [hall()];
		const capacity = createOpticalCapacity({ gpu: 2 ** 30, cpu: 2 ** 30 });
		const epoch = createSurfaceEpoch({ paging: true, capacity: () => capacity });
		await epoch.prepare(roots, signal());
		epoch.installed();
		const full = epoch.approximation();
		expect(full.coarseLevel).toBeLessThan(MAX_COARSE_LEVEL);
		// Retained pressure: halve optional pages first…
		expect(epoch.pressure()).toBe(true);
		expect(epoch.approximation().fineSlots).toBe(32);
		while (epoch.approximation().fineSlots > 0) expect(epoch.pressure()).toBe(true);
		// …then a coarser complete field, never none.
		for (let level = full.coarseLevel + 1; level <= MAX_COARSE_LEVEL; level++) {
			expect(epoch.pressure()).toBe(true);
			expect(epoch.wantsPlan()).toBe(true);
			await expect(epoch.prepare(roots, signal())).resolves.toBe(true);
			epoch.installed();
			expect(epoch.approximation()).toMatchObject({ coarseLevel: level, fineSlots: 0 });
			expect(epoch.stats().omitted).toBe(0);
		}
		expect(epoch.pressure()).toBe(false);
		epoch.reset();
		expect(capacity.stats().leases).toBe(0);
		await epoch.prepare(roots, signal());
		// Each epoch reports its own pressure.
		expect(epoch.approximation()).toMatchObject({ coarseLevel: full.coarseLevel, fineSlots: 64, halvings: 0, coarsened: 0 });
	});
});
