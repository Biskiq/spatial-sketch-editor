/**
 * I2 · the multilevel Grand Hall through the production surface epoch, in node.
 *
 * One sequential session on one evaluated Hall: cold open on the complete
 * coarse field, both Levels in one pose, an independent V1 quadrature reference
 * for view and off-camera patches and for coarse/fine seams, orbit and LRU
 * migration, pressure with coarse return and recovery, an off-camera edit
 * upstairs, finite idle, and the prepared working-light fixture (prepared twice
 * from cold, read back against live, and refused on every mismatch).
 *
 * `I2_EVIDENCE=<dir>` writes `node.json` there; nothing is written otherwise.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Group, Matrix4, PerspectiveCamera } from 'three';
import { serializeUnitEnvelope, type CameraFreeSceneDocument, type ProjectEnvelope } from '@portfolio/project-model/units';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { createOpticalCapacity, type OpticalCapacity } from '$lib/render/optics/capacity';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { queryOpticalScene } from '$lib/render/optics/query';
import { OpticalScene } from '$lib/render/optics/scene';
import { directions } from '$lib/render/skylight/sampling';
import { integrateSurfaceField, type SurfaceLight, type SurfaceVisibility } from '$lib/render/skylight/surface-field';
import { createSurfaceEpoch } from '$lib/render/skylight/surface-epoch';
import { residencyView } from '$lib/render/skylight/surface-residency';
import { CONTROL_SKY } from '../l0-laboratory/fixtures';
import { readReceiver, sourceSamples, type CandidateField } from '../l0-laboratory/producer';
import { evaluateWorld, type EvaluatedWorld } from '../l0-laboratory/world';
import {
	changeLowerFinish,
	fixtureOff,
	grandHallLayout,
	HALL,
	HALL_POSES,
	hallEnvelope,
	hallScene,
	moveUpperOpening,
} from './hall';
import {
	geometrySignature,
	PREPARED_CAPS,
	PREPARED_RECIPE,
	preparedHeader,
	readPrepared,
	sha256,
	writePrepared,
	type PreparedSignatures,
} from './prepared';
import { TraceWorker } from './trace-worker';

const TIMEOUT = 120_000;
const signal = () => new AbortController().signal;
const sky = sourceSamples([CONTROL_SKY]);
const luminance = (rgb: readonly number[]) => 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!;

function viewOf(pose: { position: Vec3; target: Vec3; fov: number }) {
	const camera = new PerspectiveCamera(pose.fov, 1.6, 0.1, 200);
	camera.position.set(...pose.position);
	camera.lookAt(...pose.target);
	camera.updateMatrixWorld(true);
	const vp = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
	return residencyView(pose.position, camera.projectionMatrix.elements, vp.elements, 600);
}

type Hall = { envelope: ProjectEnvelope; scene: CameraFreeSceneDocument; world: EvaluatedWorld };

async function hall(layout = grandHallLayout(), scene = hallScene()): Promise<Hall> {
	const envelope = await hallEnvelope(layout, scene);
	return { envelope, scene, world: await evaluateWorld(envelope) };
}

function signatures({ envelope, scene, world }: Hall): PreparedSignatures {
	const lights = scene.entities.filter((entity) => entity.kind === 'light');
	return {
		closure: sha256(serializeUnitEnvelope(envelope)),
		geometry: geometrySignature(world.snapshot),
		evaluator: sha256(PREPARED_RECIPE),
		material: sha256(JSON.stringify([scene.surfaceFinishes ?? [], scene.materials ?? []])),
		sky: sha256(JSON.stringify([CONTROL_SKY, scene.environment ?? null])),
		light: sha256(JSON.stringify(lights)),
	};
}

/** Run the epoch to idle: each prepared field is integrated and installed. */
async function settle(epoch: ReturnType<typeof createSurfaceEpoch>, world: EvaluatedWorld) {
	let installs = 0;
	while (await epoch.prepare([world.root], signal())) {
		epoch.installed(integrateSurfaceField(epoch.visibility()!, sky));
		installs += 1;
		if (installs > 4) throw new Error('the epoch did not idle');
	}
	const visibility = epoch.visibility()!;
	return { installs, visibility, light: integrateSurfaceField(visibility, sky) };
}

function field(world: EvaluatedWorld, visibility: SurfaceVisibility, light: SurfaceLight): CandidateField {
	return { world, visibility, values: light.values, decode: light.decode, sources: [CONTROL_SKY.id], seconds: { visibility: 0, integration: 0 } };
}

/** The independent reference: V1's accepted optical geometry, the same quadrature, no lattice. */
async function reference(root: Group) {
	const scene = new OpticalScene();
	const prepared = await createOpticalCapture()([root], { project: 'admitted', source: 0, assets: 0, acceptance: 0 }, null);
	expect(scene.install(prepared.update).status).toBe('installed');
	return (point: Vec3, normal: Vec3) => {
		const origin: Vec3 = [point[0] + normal[0] * 2e-3, point[1] + normal[1] * 2e-3, point[2] + normal[2] * 2e-3];
		const rgb = [0, 0, 0];
		let uncertain = 0;
		for (const [i, { direction, omega }] of directions.entries()) {
			const cos = normal[0] * direction[0] + normal[1] * direction[1] + normal[2] * direction[2];
			if (cos <= 0) continue;
			const result = queryOpticalScene(scene, { kind: 'nearest', ray: { origin, direction: direction as Vec3, far: 1e4, mip: 0 } });
			if (result.status === 'hit') continue;
			if (result.status !== 'clear') uncertain += 1;
			for (let k = 0; k < 3; k++) rgb[k]! += sky.samples[i]![k]! * cos * omega;
		}
		return { rgb, uncertain };
	};
}

/** The equally oriented open-sky signal: the L0 scale for an error. */
function open(normal: Vec3) {
	let sum = 0;
	for (const [i, { direction, omega }] of directions.entries()) {
		const cos = normal[0] * direction[0] + normal[1] * direction[1] + normal[2] * direction[2];
		if (cos > 0) sum += luminance(sky.samples[i]!) * cos * omega;
	}
	return sum;
}

const at = (chart: SurfaceVisibility['charts'][number], u: number, v: number): Vec3 => {
	const s = chart.rectangle ? u : u * (1 - v);
	return [0, 1, 2].map((k) => chart.anchor[k]! + s * chart.edgeU[k]! + v * chart.edgeV[k]!) as unknown as Vec3;
};

let capacity: OpticalCapacity;
let epoch: ReturnType<typeof createSurfaceEpoch>;
let original: Hall;
let cold: Awaited<ReturnType<typeof settle>>;
let both: Awaited<ReturnType<typeof settle>>;
let refer: Awaited<ReturnType<typeof reference>>;
const evidence: Record<string, unknown> = {};

beforeAll(async () => {
	vi.stubGlobal('Worker', TraceWorker);
	TraceWorker.reset();
	capacity = createOpticalCapacity();
	epoch = createSurfaceEpoch({ paging: true, capacity: () => capacity });
	original = await hall();
	refer = await reference(original.world.root);
}, TIMEOUT);

afterAll(() => {
	vi.unstubAllGlobals();
	evidence.capacity = capacity.stats();
	const out = process.env.I2_EVIDENCE;
	if (out) writeFileSync(join(out, 'node.json'), JSON.stringify(evidence, null, 1));
});

describe('I2 Grand Hall (node, production surface epoch)', () => {
	it('opens cold on a complete coarse field: every occurrence charted, nothing omitted, within budget', async () => {
		cold = await settle(epoch, original.world);
		const { visibility } = cold;
		expect(visibility.omitted).toBe(0);
		expect(visibility.pages).toHaveLength(0);
		const meshes = original.world.snapshot.meshes.filter((mesh) => mesh.charts.length > 0).length;
		for (let mesh = 0; mesh < meshes; mesh++) expect(visibility.ranges[2 * mesh + 1]).toBeGreaterThan(0);
		const stats = capacity.stats();
		expect(stats.peak.gpu).toBeLessThanOrEqual(stats.limits.gpu);
		evidence.cold = { ...epoch.stats(), coarseLevel: visibility.coarseLevel, triangles: original.world.snapshot.triangles.length, meshes };
	}, TIMEOUT);

	it('shows both Levels in one pose: pages on each, the physical problem unchanged', async () => {
		expect(epoch.setView(viewOf(HALL_POSES.both))).toBe(true);
		both = await settle(epoch, original.world);
		const { visibility } = both;
		const heights = visibility.pages.map(({ chart }) => visibility.charts[chart]!.anchor[1]);
		const lower = heights.filter((y) => y < HALL.groundHeight).length;
		const upper = heights.filter((y) => y >= HALL.groundHeight).length;
		expect(lower).toBeGreaterThan(0);
		expect(upper).toBeGreaterThan(0);
		// Every trace saw the same triangles, and the coarse charts kept their samples.
		const [first, ...rest] = TraceWorker.requests;
		for (const request of rest) expect(request.snapshot).toEqual(first!.snapshot);
		const coarse = (v: SurfaceVisibility) => v.charts.filter(({ key }) => key?.includes('|c')).map(({ key, width, height }) => [key, width, height]);
		expect(coarse(visibility)).toEqual(coarse(cold.visibility));
		evidence.both = { pages: visibility.pages.length, lower, upper, ...epoch.stats() };
	}, TIMEOUT);

	it('reads view patches finer than the coarse field and keeps coarse/fine seams small, against the V1 quadrature', async () => {
		const fine = field(original.world, both.visibility, both.light);
		const coarseField = field(original.world, cold.visibility, cold.light);
		const worst: unknown[] = [];
		const errors = { view: { fine: [] as number[], coarse: [] as number[] }, offCamera: [] as number[], seams: [] as number[] };
		const paged = new Set(both.visibility.pages.map(({ chart }) => chart));
		for (const { chart: index } of both.visibility.pages.filter((_, i) => i % 4 === 0)) {
			const chart = both.visibility.charts[index]!;
			for (const [u, v] of [[0.31, 0.37], [0.68, 0.59]] as const) {
				const point = at(chart, u, v);
				const read = readReceiver(fine, point, chart.normal);
				const parent = readReceiver(coarseField, point, chart.normal);
				if (!read || !parent || !paged.has(read.chart)) continue;
				const truth = refer(point, chart.normal);
				const scale = open(chart.normal);
				if (Math.abs(luminance(read.rgb) - luminance(truth.rgb)) / scale > 0.1) worst.push({ point, normal: chart.normal, read: luminance(read.rgb), parent: luminance(parent.rgb), truth: luminance(truth.rgb), scale, key: chart.key });
				errors.view.fine.push(Math.abs(luminance(read.rgb) - luminance(truth.rgb)) / scale);
				errors.view.coarse.push(Math.abs(luminance(parent.rgb) - luminance(truth.rgb)) / scale);
			}
			// The seam on the page's own edge: just inside the page against just outside it.
			const inside = at(chart, 0.5, 0.995);
			const outside = at(chart, 0.5, 1.005);
			const a = readReceiver(fine, inside, chart.normal);
			const b = readReceiver(fine, outside, chart.normal);
			if (a && b && a.chart !== b.chart) errors.seams.push(Math.abs(luminance(a.rgb) - luminance(b.rgb)) / open(chart.normal));
		}
		// Off camera: coarse charts of meshes with no page.
		const pagedMeshes = new Set<number>();
		for (let mesh = 0; mesh < both.visibility.ranges.length / 2; mesh++) {
			const first = both.visibility.ranges[2 * mesh]!;
			for (let i = first; i < first + both.visibility.ranges[2 * mesh + 1]!; i++) if (paged.has(i)) pagedMeshes.add(mesh);
		}
		for (let mesh = 0; mesh < both.visibility.ranges.length / 2; mesh++) {
			if (pagedMeshes.has(mesh)) continue;
			const first = both.visibility.ranges[2 * mesh]!;
			for (let i = first; i < first + both.visibility.ranges[2 * mesh + 1]!; i += 3) {
				const chart = both.visibility.charts[i]!;
				const point = at(chart, 0.43, 0.41);
				// Wall soles rest on a slab top: a reference ray from them starts inside the slab.
				const sole = chart.normal[1] < -0.99 && [0, HALL.upper].some((y) => Math.abs(point[1] - y) < 1e-3);
				const read = sole ? null : readReceiver(fine, point, chart.normal);
				if (!read) continue;
				const truth = refer(point, chart.normal);
				errors.offCamera.push(Math.abs(luminance(read.rgb) - luminance(truth.rgb)) / open(chart.normal));
				if (Math.abs(luminance(read.rgb) - luminance(truth.rgb)) / open(chart.normal) > 0.1) worst.push({ point, normal: chart.normal, read: luminance(read.rgb), truth: luminance(truth.rgb), uncertain: truth.uncertain, open: open(chart.normal), key: chart.key, mesh, name: (original.world.snapshot.sources.meshes.find(() => true) && [...original.world.snapshot.objects].find(([, i]) => i === mesh)?.[0].name) });
			}
		}
		const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
		const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length * 0.95)] ?? 0;
		const summary = Object.fromEntries(
			[['viewFine', errors.view.fine], ['viewCoarse', errors.view.coarse], ['offCamera', errors.offCamera], ['seams', errors.seams]].map(([name, values]) => [
				name,
				{ n: (values as number[]).length, median: median(values as number[]), p95: p95(values as number[]), max: Math.max(0, ...(values as number[])) },
			]),
		);
		evidence.reference = { ...summary, worst: worst.slice(0, 6), scale: 'fraction of the equally oriented open-sky signal (L0)' };
		expect(errors.view.fine.length).toBeGreaterThan(10);
		expect(errors.offCamera.length).toBeGreaterThan(50);
		// Gates fixed from the first measured run (Grand Hall, coarse level 2), with margin.
		expect(p95(errors.view.fine)).toBeLessThanOrEqual(0.03);
		expect(median(errors.view.fine)).toBeLessThanOrEqual(median(errors.view.coarse));
		expect(Math.max(...errors.seams)).toBeLessThanOrEqual(0.03);
		expect(median(errors.offCamera)).toBeLessThanOrEqual(0.01);
		// Declared coarse limit: 0.2 m wall-top strips at the slab edge under 1.08 m spacing.
		expect(Math.max(...errors.offCamera)).toBeLessThanOrEqual(0.25);
	}, TIMEOUT);

	it('orbits to the lower hall: least-recently-used pages leave, their points read the coarse parent exactly', async () => {
		const before = new Set(both.visibility.pages.map(({ key }) => key));
		expect(epoch.setView(viewOf(HALL_POSES.lower))).toBe(true);
		const lower = await settle(epoch, original.world);
		const after = new Set(lower.visibility.pages.map(({ key }) => key));
		const evicted = [...before].filter((key) => !after.has(key));
		expect(evicted.length).toBeGreaterThan(0);
		expect([...after].some((key) => !before.has(key))).toBe(true);
		const now = field(original.world, lower.visibility, lower.light);
		const coarse = field(original.world, cold.visibility, cold.light);
		let compared = 0;
		for (const key of evicted) {
			const chart = both.visibility.charts[both.visibility.pages.find((page) => page.key === key)!.chart]!;
			const point = at(chart, 0.37, 0.43);
			const read = readReceiver(now, point, chart.normal);
			const parent = readReceiver(coarse, point, chart.normal);
			if (!read || !parent) continue;
			expect(read.rgb).toEqual(parent.rgb);
			compared += 1;
		}
		expect(compared).toBeGreaterThan(0);
		evidence.orbit = { evicted: evicted.length, admitted: [...after].filter((key) => !before.has(key)).length, compared, ...epoch.stats() };
	}, TIMEOUT);

	it('halves fine detail under pressure and keeps a complete field that reads the coarse parent where pages left', async () => {
		const before = epoch.visibility()!;
		expect(epoch.pressure()).toBe(true);
		const pressed = await settle(epoch, original.world);
		const { approximation } = epoch.stats();
		expect(approximation.fineSlots).toBe(32);
		expect(pressed.visibility.pages.length).toBeLessThanOrEqual(32);
		expect(pressed.visibility.omitted).toBe(0);
		const kept = new Set(pressed.visibility.pages.map(({ key }) => key));
		const now = field(original.world, pressed.visibility, pressed.light);
		const coarse = field(original.world, cold.visibility, cold.light);
		let compared = 0;
		for (const page of before.pages.filter(({ key }) => !kept.has(key))) {
			const chart = before.charts[page.chart]!;
			const point = at(chart, 0.52, 0.48);
			const read = readReceiver(now, point, chart.normal);
			const parent = readReceiver(coarse, point, chart.normal);
			if (!read || !parent) continue;
			expect(read.rgb).toEqual(parent.rgb);
			compared += 1;
		}
		expect(compared).toBeGreaterThan(0);
		evidence.pressure = { pages: pressed.visibility.pages.length, compared, ...epoch.stats() };
	}, TIMEOUT);

	it('idles finitely: a rested view with nothing to change traces nothing', async () => {
		const traces = TraceWorker.requests.length;
		expect(await epoch.prepare([original.world.root], signal())).toBe(false);
		epoch.setView(viewOf(HALL_POSES.lower));
		expect(await epoch.prepare([original.world.root], signal())).toBe(false);
		expect(epoch.wantsPlan()).toBe(false);
		expect(TraceWorker.requests.length).toBe(traces);
	}, TIMEOUT);

	it('moves an opening upstairs out of view: the edit footprint pages off-camera, then the view recovers its cold pages', async () => {
		const moved = await hall(moveUpperOpening(grandHallLayout()));
		// Topology replacement with equal counts: the same triangles count, other positions.
		expect(moved.world.snapshot.triangles.length).toBe(original.world.snapshot.triangles.length);
		expect(geometrySignature(moved.world.snapshot)).not.toBe(geometrySignature(original.world.snapshot));
		epoch.reset();
		epoch.setView(viewOf(HALL_POSES.lower));
		const eastOf = (visibility: SurfaceVisibility) =>
			visibility.pages.filter(({ chart }) => {
				const { anchor } = visibility.charts[chart]!;
				return anchor[0] > HALL.width - 1 && anchor[1] > HALL.upper;
			});
		// The first field after the edit pages its off-camera footprint.
		expect(await epoch.prepare([moved.world.root], signal())).toBe(true);
		const first = epoch.visibility()!;
		// Installing it asks the producer to queue the re-plan that returns the slots.
		expect(epoch.installed(integrateSurfaceField(first, sky))).toBe(true);
		const east = eastOf(first);
		expect(east.length).toBeGreaterThan(0);
		// Serviced, the footprint returns its slots: the rested view holds a cold open's pages.
		const edited = await settle(epoch, moved.world);
		expect(epoch.stats().approximation.fineSlots).toBe(64);
		expect(eastOf(edited.visibility)).toHaveLength(0);
		expect(epoch.wantsPlan()).toBe(false);
		const cold = createSurfaceEpoch({ paging: true, capacity: () => createOpticalCapacity() });
		cold.setView(viewOf(HALL_POSES.lower));
		const fresh = await settle(cold, moved.world);
		const keys = (visibility: SurfaceVisibility) => visibility.pages.map(({ key }) => key).sort();
		expect(keys(edited.visibility)).toEqual(keys(fresh.visibility));
		expect(epoch.stats().residency.staleRefusals).toBe(0);
		evidence.edit = { eastUpperPages: east.length, pages: edited.visibility.pages.length, ...epoch.stats() };
	}, TIMEOUT);
});

function withHeader(file: Uint8Array, change: (header: Record<string, any>) => void): Uint8Array {
	const header = preparedHeader(file) as unknown as Record<string, any>;
	const length = new DataView(file.buffer, file.byteOffset).getUint32(4, true);
	change(header);
	const text = new TextEncoder().encode(JSON.stringify(header));
	const out = new Uint8Array(8 + text.length + file.length - 8 - length);
	out.set(file.subarray(0, 4));
	new DataView(out.buffer).setUint32(4, text.length, true);
	out.set(text, 8);
	out.set(file.subarray(8 + length), 8 + text.length);
	return out;
}

describe('I2 prepared working light (internal fixture)', () => {
	let file: Uint8Array;
	let live: Parameters<typeof readPrepared>[1];

	it('prepares twice from cold to the same bytes, and reads back exactly what live produced', async () => {
		file = writePrepared({ snapshot: original.world.snapshot, visibility: both.visibility, light: both.light, source: signatures(original), precision: 'cpu-f32-to-f16' });
		// The second preparation: a new world (new uuids), a new epoch, the same pinned pose sequence.
		const second = await hall();
		const own = createSurfaceEpoch({ paging: true, capacity: () => createOpticalCapacity() });
		await settle(own, second.world);
		own.setView(viewOf(HALL_POSES.both));
		const again = await settle(own, second.world);
		const repeat = writePrepared({ snapshot: second.world.snapshot, visibility: again.visibility, light: again.light, source: signatures(second), precision: 'cpu-f32-to-f16' });
		expect(sha256(repeat)).toBe(sha256(file));
		expect(repeat.length).toBe(file.length);
		expect(repeat.every((byte, i) => byte === file[i])).toBe(true);
		live = { snapshot: second.world.snapshot, layout: again.visibility, source: signatures(second), precision: 'cpu-f32-to-f16' };
		const read = readPrepared(file, live);
		expect(read.kind).toBe('read');
		if (read.kind !== 'read') return;
		expect(read.light.decode).toBe(again.light.decode);
		expect(Array.from(read.light.values)).toEqual(Array.from(again.light.values.subarray(0, read.light.values.length)));
		const prepared = field(second.world, again.visibility, read.light);
		const current = field(second.world, again.visibility, again.light);
		for (const { chart: index } of again.visibility.pages.slice(0, 12)) {
			const chart = again.visibility.charts[index]!;
			const point = at(chart, 0.4, 0.6);
			expect(readReceiver(prepared, point, chart.normal)?.rgb).toEqual(readReceiver(current, point, chart.normal)?.rgb);
		}
		const header = preparedHeader(file);
		evidence.prepared = {
			bytes: file.length,
			sha256: sha256(file),
			charts: header.coverage.length,
			pages: header.coverage.filter(({ role }) => role === 'page').length,
			payloadBytes: header.payload.bytes,
			allocated: read.allocated,
			recipe: header.recipe,
		};
	}, TIMEOUT);

	it('refuses every mismatch before allocating and falls back to the current source', async () => {
		const refused = (bytes: Uint8Array, against = live, caps = PREPARED_CAPS) => {
			const read = readPrepared(bytes, against, caps);
			return read.kind === 'refused' ? read.reason : 'read';
		};
		expect(refused(file.subarray(0, file.length - 10))).toBe('truncated: payload');
		expect(refused(file.subarray(0, 6))).toBe('truncated: no preamble');
		const flipped = file.slice();
		flipped[flipped.length - 3]! ^= 1;
		expect(refused(flipped)).toBe('integrity: payload hash');
		expect(refused(withHeader(file, (h) => (h.version = 2)))).toBe('unsupported_format_version');
		expect(refused(withHeader(file, (h) => (h.recipe = 'lf5-surface-field/directions=512')))).toBe('incompatible: recipe/build');
		expect(refused(withHeader(file, (h) => (h.coverage[1].offset += 1)))).toBe('corrupt: offsets not monotone');
		expect(refused(withHeader(file, (h) => (h.payload.bytes *= 64)))).toBe('corrupt: declared payload length');
		expect(refused(file, live, { headerBytes: PREPARED_CAPS.headerBytes, payloadBytes: 1024 })).toBe('cap: payload');
		// A stale file for another occurrence: one chart key moved onto a different wall.
		expect(
			refused(withHeader(file, (h) => (h.coverage[0].key = h.coverage[0].key.replace(/^[^|]+/, 'VisitorPhysicalWall:another')))),
		).toBe('coverage: chart mismatch');
		// GPU half-precision output is a different derivative with its own content hash.
		const gpu = writePrepared({ snapshot: original.world.snapshot, visibility: both.visibility, light: both.light, source: signatures(original), precision: 'gpu-f16' });
		expect(sha256(gpu)).not.toBe(sha256(file));
		expect(refused(gpu)).toBe('incompatible: precision');
		// Each edit changes the closure and its own signature.
		const finish = await hall(grandHallLayout(), changeLowerFinish(hallScene()));
		const off = await hall(grandHallLayout(), fixtureOff(hallScene()));
		const moved = await hall(moveUpperOpening(grandHallLayout()));
		const sigs = { finish: signatures(finish), off: signatures(off), moved: signatures(moved) };
		expect(sigs.finish.material).not.toBe(live.source.material);
		expect(sigs.off.light).not.toBe(live.source.light);
		expect(sigs.moved.geometry).not.toBe(live.source.geometry);
		for (const source of Object.values(sigs)) expect(refused(file, { ...live, source })).toBe('stale: closure');
		// Equal vertex counts after topology replacement: geometry alone refuses.
		expect(refused(file, { ...live, source: { ...live.source, geometry: sigs.moved.geometry } })).toBe('stale: geometry');
		// A different residency plan is different coverage.
		expect(refused(file, { ...live, layout: cold.visibility })).toBe('coverage: chart count');
		// The consumer realizes from the current source on any refusal.
		const lightFor = (bytes: Uint8Array) => {
			const read = readPrepared(bytes, live);
			return read.kind === 'read' ? read.light : integrateSurfaceField(live.layout as SurfaceVisibility, sky);
		};
		const fallback = lightFor(flipped);
		const current = integrateSurfaceField(live.layout as SurfaceVisibility, sky);
		expect(Array.from(fallback.values)).toEqual(Array.from(current.values));
	}, TIMEOUT);
});
