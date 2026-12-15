import { describe, expect, it } from 'vitest';
import { Box3, Mesh } from 'three';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import { createDiffuseHost, type DiffuseJob } from '$lib/render/diffuse/host';
import {
	buildPortalTable,
	emptyTable,
	newPortalStats,
	PortalGuide,
	portalCrossing,
} from '$lib/render/diffuse/portal';
import type { DiffuseSources, Receiver } from '$lib/render/diffuse/types';
import { uniformSky } from '../d1-qualification/fixtures';
import { opticalWorld } from '../d1-qualification/world';
import { registerOpticalEntity } from '$lib/render/optics/identity';
import { gableRoom, matte, openingRecord, panel, roomWithOpenings } from './fixtures';

const ROOM: [number, number, number] = [4, 3, 5];
const WINDOW = openingRecord('room/window', 2, 1, 1, 1.2);
const RECEIVER: Receiver = { position: [2, 1.5, 3], normal: [0, 0, -1] };
const SOURCES: DiffuseSources = { sky: uniformSky(1), lights: [], key: 'uniform-d3' };

function room() {
	return roomWithOpenings(ROOM, [{ x: 2, sill: 1, width: 1, height: 1.2 }], matte([0.5, 0.5, 0.5]), [
		WINDOW,
	]);
}

async function gatherSky(
	portals: 'off' | 'area',
	seed: number,
	receivers: readonly Receiver[] = [RECEIVER],
	gatherRays = 4096,
	root = room(),
	chunked = false,
) {
	const world = opticalWorld([root]);
	await world.install();
	const engine = new DiffuseEngine({
		patch: 0.75,
		rays: 64,
		maxRays: 64,
		seed,
		portals,
		portalShare: 0.5,
	});
			const result = await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: SOURCES,
			receivers,
			changes: world.take(),
			gatherRays,
			pause: async () => {},
			slice: chunked ? -1 : 0,
		});
	if (result === 'cancelled') throw new Error('cancelled');
	return result;
}


function jobRoom(reverse: boolean) {
	const root = room();
	const group = root.children[0]!;
	const meshes: Mesh[] = [];
	group.traverse((object) => {
		if ((object as Mesh).isMesh) meshes.push(object as Mesh);
	});
	for (const mesh of meshes) {
		mesh.updateMatrixWorld(true);
		const box = new Box3().setFromObject(mesh);
		const bounds = [
			...box.min.toArray().map((value) => value.toFixed(5)),
			...box.max.toArray().map((value) => value.toFixed(5)),
			mesh.geometry.type,
		].join(',');
		registerOpticalEntity(mesh, `job:${bounds}`);
	}
	if (reverse) group.children.reverse();
	return root;
}

function jobReflectance(root: Mesh | import('three').Group): DiffuseJob['reflectance'] {
	const materials = new Map<string, { rho: [number, number, number] }>();
	root.traverse((object) => {
		if (!(object instanceof Mesh)) return;
		const material = object.material as {
			uuid: string;
			color: { r: number; g: number; b: number };
		};
		materials.set(material.uuid, {
			rho: [material.color.r, material.color.g, material.color.b],
		});
	});
	return [...materials];
}

async function hostJobRun(reverse: boolean, receivers: readonly Receiver[]) {
	const root = jobRoom(reverse);
	const world = opticalWorld([root]);
	const epoch = (await world.install()).epoch;
	const host = createDiffuseHost(world.scene);
	host.installed(world.take());
	const outcome = await host.run(1, epoch, {
		options: {
			patch: 0.75,
			rays: 64,
			maxRays: 64,
			seed: 23,
			portals: 'area',
			portalShare: 0.5,
		},
		reflectance: jobReflectance(root),
		sources: SOURCES,
		receivers: [...receivers],
		gatherRays: 512,
		patches: true,
	});
	if (outcome.status !== 'published') throw new Error(outcome.status);
	return outcome.result;
}

function meanAndError(values: readonly number[]) {
	const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
	if (values.length < 2) return { mean, error: Infinity };
	const variance =
		values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
	return { mean, error: Math.sqrt(variance / values.length) };
}

describe('D3 portal-guided sampling', () => {
	it('integrates to one over the sphere (area-to-solid-angle density)', () => {
		const table = emptyTable([WINDOW], 4);
		const guide = new PortalGuide(table, { portal: 0.6, sky: 0 }, null, newPortalStats());
		const origin = [2, 1.5, 3] as [number, number, number];
		const normal = [0, 0, -1] as [number, number, number];
		const rows = 1024;
		const columns = 2048;
		const dTheta = Math.PI / rows;
		const dPhi = (2 * Math.PI) / columns;
		let integral = 0;
		for (let j = 0; j < rows; j++) {
			const theta = (j + 0.5) * dTheta;
			const cosTheta = Math.cos(theta);
			const sinTheta = Math.sin(theta);
			for (let i = 0; i < columns; i++) {
				const phi = (i + 0.5) * dPhi;
				const direction: [number, number, number] = [
					sinTheta * Math.cos(phi),
					cosTheta,
					sinTheta * Math.sin(phi),
				];
				integral += guide.density(origin, normal, direction) * sinTheta * dTheta * dPhi;
			}
		}
		expect(integral).toBeGreaterThan(0.985);
		expect(integral).toBeLessThan(1.015);
	});

	it('sums overlapping proposal densities', () => {
		const a = openingRecord('overlap/a', 1.75, 1, 1, 1);
		const b = openingRecord('overlap/b', 2.25, 1, 1, 1);
		const one = (apertures: readonly (typeof a)[]) =>
			new PortalGuide(emptyTable(apertures, 4), { portal: 0.75, sky: 0 }, null, newPortalStats());
		const origin = [2, 1.5, 3] as [number, number, number];
		const normal = [0, 0, -1] as [number, number, number];
		const direction = [0, 0, -1] as [number, number, number];
		expect(portalCrossing(a, origin, direction)).not.toBeNull();
		expect(portalCrossing(b, origin, direction)).not.toBeNull();
		const singleA = one([a]).density(origin, normal, direction);
		const singleB = one([b]).density(origin, normal, direction);
		const both = one([a, b]).density(origin, normal, direction);
		// Both openings have equal selection mass, so the joint proposal is the
		// average of the two one-opening proposals: the shared direction is sampled
		// by both components and the density is their sum, never one of them.
		expect(both).toBeCloseTo(0.5 * singleA + 0.5 * singleB, 10);
	});

	it('agrees with fresh full-support integration and lowers variance', async () => {
		const off: number[] = [];
		const area: number[] = [];
		const offBounce: number[] = [];
		const areaBounce: number[] = [];
		for (let seed = 1; seed <= 6; seed++) {
			const base = await gatherSky('off', seed);
			const guided = await gatherSky('area', seed);
			off.push(base.receivers.sky[0]!);
			area.push(guided.receivers.sky[0]!);
			offBounce.push(base.receivers.bounceOne[0]!);
			areaBounce.push(guided.receivers.bounceOne[0]!);
		}
		const baseline = meanAndError(off);
		const guided = meanAndError(area);
		const baselineBounce = meanAndError(offBounce);
		const guidedBounce = meanAndError(areaBounce);
		expect(baseline.mean).toBeGreaterThan(0);
		expect(baselineBounce.mean).toBeGreaterThan(0);
		expect(Math.abs(guided.mean - baseline.mean)).toBeLessThan(
			3 * Math.sqrt(baseline.error ** 2 + guided.error ** 2) + 1e-9,
		);
		expect(Math.abs(guidedBounce.mean - baselineBounce.mean)).toBeLessThan(
			3 * Math.sqrt(baselineBounce.error ** 2 + guidedBounce.error ** 2) + 1e-9,
		);
		expect(guided.error).toBeLessThan(baseline.error);
	});

	it('is deterministic and independent of receiver order (paused batch included)', async () => {
		const other: Receiver = { position: [1, 1, 3], normal: [0, 0, -1] };
		const first = await gatherSky('area', 7, [RECEIVER, other]);
		const repeat = await gatherSky('area', 7, [RECEIVER, other]);
		expect([...repeat.receivers.sky]).toEqual([...first.receivers.sky]);
		expect([...repeat.receivers.bounceOne]).toEqual([...first.receivers.bounceOne]);
		const swapped = await gatherSky('area', 7, [other, RECEIVER]);
		expect(swapped.receivers.sky[3]).toBeCloseTo(first.receivers.sky[0]!, 12);
		expect(swapped.receivers.sky[0]).toBeCloseTo(first.receivers.sky[3]!, 12);
		expect(swapped.receivers.bounceOne[3]).toBeCloseTo(first.receivers.bounceOne[0]!, 12);
	});


	it('replays reordered worker jobs with identical per-key ray tuples', async () => {
		const other: Receiver = { position: [1, 1.2, 3], normal: [0, 0, -1] };
		const forward = await gatherSky('area', 23, [RECEIVER, other], 512, jobRoom(false));
		// The reversed run yields at every checkpoint and swaps both receiver job
		// order and scene-occurrence order.
		const reversed = await gatherSky(
			'area',
			23,
			[other, RECEIVER],
			512,
			jobRoom(true),
			true,
		);
		expect(reversed.patches.keys).toEqual(forward.patches.keys);
		for (const field of ['sky', 'bounceOne', 'remaining'] as const) {
			expect([...reversed.receivers[field].slice(0, 3)]).toEqual([
				...forward.receivers[field].slice(3, 6),
			]);
			expect([...reversed.receivers[field].slice(3, 6)]).toEqual([
				...forward.receivers[field].slice(0, 3),
			]);
		}
		expect(reversed.work.exchange.rays).toBe(forward.work.exchange.rays);
		expect(reversed.work.gather.rays).toBe(forward.work.gather.rays);
		expect(reversed.work.portal.cells).toBe(forward.work.portal.cells);
		expect(reversed.work.portal.crossings).toBe(forward.work.portal.crossings);
		expect(reversed.work.portal.portalShare).toBe(forward.work.portal.portalShare);
	});

	it('replays reordered worker host jobs with identical per-key ray tuples', async () => {
		const other: Receiver = { position: [1, 1.2, 3], normal: [0, 0, -1] };
		const forward = await hostJobRun(false, [RECEIVER, other]);
		const reversed = await hostJobRun(true, [other, RECEIVER]);
		expect(forward.patches).not.toBeNull();
		expect(reversed.patches).not.toBeNull();
		expect(reversed.patches!.keys).toEqual(forward.patches!.keys);
		for (const field of ['sky', 'bounceOne', 'remaining'] as const) {
			expect([...reversed.receivers[field].slice(0, 3)]).toEqual([
				...forward.receivers[field].slice(3, 6),
			]);
			expect([...reversed.receivers[field].slice(3, 6)]).toEqual([
				...forward.receivers[field].slice(0, 3),
			]);
		}
	});

	it('estimates an occluded opening region without bias under a skewed histogram', () => {
		// The proposal is deliberately concentrated on the right half while the
		// integrand is the left half: this is the screened-opening failure mode in
		// miniature. Importance weights must recover the left half's solid angle.
		const table = buildPortalTable([WINDOW], 4, [
			{ portal: 0, side: 0, u: 0.4, v: 0.4, direction: [0, 0, -1], weight: 10 },
		]);
		const guide = new PortalGuide(table, { portal: 0.75, sky: 0 }, null, newPortalStats());
		const origin = [2, 1.5, 3] as [number, number, number];
		const normal = [0, 0, -1] as [number, number, number];
		// Exact solid angle of the left half of the 1 × 1.2 opening.
		const area = 0.5 * 1.2;
		const samples = 256;
		let exact = 0;
		for (let j = 0; j < samples; j++)
			for (let i = 0; i < samples; i++) {
				const x = -0.5 + (i + 0.5) * (0.5 / samples);
				const y = -0.6 + (j + 0.5) * (1.2 / samples);
				const dx = 2 + x - origin[0];
				const dy = 1.6 + y - origin[1];
				const dz = 0 - origin[2];
				const distance = Math.hypot(dx, dy, dz);
				exact += (-dz / distance) / distance ** 2;
			}
		exact *= area / samples ** 2;
		const stream = (index: number, dimension: number) => {
			const value = Math.sin((index + 1) * (dimension + 1) * 12.9898) * 43758.5453;
			return value - Math.floor(value);
		};
		let estimate = 0;
		const count = 120_000;
		for (let k = 0; k < count; k++) {
			const proposal = guide.propose(origin, normal, stream, k);
			const hit = portalCrossing(WINDOW, origin, proposal.direction);
			if (hit && hit.u < 0) estimate += proposal.weight;
		}
		// weight is cosθ/(π·pdf); the hemisphere integral of cosθ is π·(the mean
		// of the indicator), so the solid angle is π × the weighted mean.
		estimate = (estimate / count) * Math.PI;
		expect(Math.abs(estimate - exact) / exact).toBeLessThan(0.02);
	});

	it('normalizes a measured histogram table to one over the sphere', () => {
		const table = buildPortalTable([WINDOW], 4, [
			{ portal: 0, side: 0, u: -0.4, v: -0.4, direction: [0, 0, -1], weight: 2 },
			{ portal: 0, side: 0, u: -0.1, v: 0.2, direction: [0, 0, -1], weight: 1 },
		]);
		const guide = new PortalGuide(table, { portal: 0.75, sky: 0 }, null, newPortalStats());
		const origin = [2, 1.5, 3] as [number, number, number];
		const normal = [0, 0, -1] as [number, number, number];
		const rows = 512;
		const columns = 1024;
		const dTheta = Math.PI / rows;
		const dPhi = (2 * Math.PI) / columns;
		let integral = 0;
		for (let j = 0; j < rows; j++) {
			const theta = (j + 0.5) * dTheta;
			const sinTheta = Math.sin(theta);
			for (let i = 0; i < columns; i++) {
				const phi = (i + 0.5) * dPhi;
				integral +=
					guide.density(origin, normal, [
						sinTheta * Math.cos(phi),
						Math.cos(theta),
						sinTheta * Math.sin(phi),
					]) *
					sinTheta *
					dTheta *
					dPhi;
			}
		}
		expect(integral).toBeGreaterThan(0.97);
		expect(integral).toBeLessThan(1.03);
	});

	it('lights a previously zero-weight bin when a crossing moves into it', () => {
		const dark = buildPortalTable([WINDOW], 4, [
			{ portal: 0, side: 0, u: -0.4, v: -0.4, direction: [0, 0, -1], weight: 1 },
		]);
		const entry = dark.portals[0]!;
		expect(entry.measured[0]!.some((value) => value > 0)).toBe(true);
		const cold = entry.measured[0]!.findIndex((value, index) => index > 0 && value === 0);
		expect(cold).toBeGreaterThan(0);
		// The floor keeps every cell samplable even while its measured flux is 0.
		expect(entry.probability[0]![cold]).toBeGreaterThan(0);
		const lit = buildPortalTable([WINDOW], 4, [
			{ portal: 0, side: 0, u: 0.4, v: 0.4, direction: [0.4, 0.5, -3], weight: 10 },
			{ portal: 0, side: 0, u: -0.4, v: -0.4, direction: [0, 0, -1], weight: 1 },
		]);
		const origin = [2, 1.5, 3] as [number, number, number];
		const normal = [0, 0, -1] as [number, number, number];
		const direction: [number, number, number] = [0.4, 0.5, -3];
		const length = Math.hypot(...direction);
		const unit = direction.map((value) => value / length) as [number, number, number];
		const before = new PortalGuide(dark, { portal: 0.6, sky: 0 }, null, newPortalStats()).density(
			origin,
			normal,
			unit,
		);
		const after = new PortalGuide(lit, { portal: 0.6, sky: 0 }, null, newPortalStats()).density(
			origin,
			normal,
			unit,
		);
		expect(after).toBeGreaterThan(before);
	});

	it('builds a normalized pinned table from a real screened batch', async () => {
		const root = roomWithOpenings(
			ROOM,
			[{ x: 2, sill: 1, width: 1, height: 1.2 }],
			matte([0.5, 0.5, 0.5]),
			[WINDOW],
		);
		root.add(panel([3.1, 1.5, 1.5], [0, 0, 1], 2.2, 3, matte([0.5, 0.5, 0.5])));
		const world = opticalWorld([root]);
		await world.install();
		const engine = new DiffuseEngine({
			patch: 0.75,
			rays: 128,
			maxRays: 128,
			seed: 1,
			portals: 'histogram',
			portalShare: 0.6,
		});
		const cold = await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: SOURCES,
			receivers: [RECEIVER],
			changes: world.take(),
			gatherRays: 4096,
		});
		if (cold === 'cancelled') throw new Error('cancelled');
		const table = engine.portalTable();
		expect(table).not.toBeNull();
		expect(table!.mode).toBe('histogram');
		const guide = new PortalGuide(table!, { portal: 0.6, sky: 0 }, null, newPortalStats());
		const rows = 512;
		const columns = 1024;
		const dTheta = Math.PI / rows;
		const dPhi = (2 * Math.PI) / columns;
		let integral = 0;
		for (let j = 0; j < rows; j++) {
			const theta = (j + 0.5) * dTheta;
			const sinTheta = Math.sin(theta);
			for (let i = 0; i < columns; i++) {
				const phi = (i + 0.5) * dPhi;
				integral +=
					guide.density(RECEIVER.position, RECEIVER.normal, [
						sinTheta * Math.cos(phi),
						Math.cos(theta),
						sinTheta * Math.sin(phi),
					]) *
					sinTheta *
					dTheta *
					dPhi;
			}
		}
		expect(integral).toBeGreaterThan(0.96);
		expect(integral).toBeLessThan(1.04);
	});

	it('measures a histogram after the first batch and pins it for the next', async () => {
		const world = opticalWorld([room()]);
		await world.install();
		const engine = new DiffuseEngine({
			patch: 0.75,
			rays: 128,
			maxRays: 128,
			seed: 3,
			portals: 'histogram',
			portalShare: 0.6,
		});
		const first = await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: SOURCES,
			receivers: [RECEIVER],
			changes: world.take(),
			gatherRays: 512,
		});
		if (first === 'cancelled') throw new Error('cancelled');
		expect(first.work.portal.portals).toBe(1);
		expect(first.work.portal.crossings).toBeGreaterThan(0);
		expect(first.work.portal.tableMilliseconds).toBeGreaterThanOrEqual(0);
		const second = await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: SOURCES,
			receivers: [RECEIVER],
			changes: world.take(),
			gatherRays: 512,
		});
		if (second === 'cancelled') throw new Error('cancelled');
		expect(second.work.portal.mode).toBe('histogram');
		// The first batch sampled the area proposal. The next batch samples the
		// measured histogram, whose content key differs, so every retained ray is
		// recast rather than mixed across proposal densities.
		expect(second.work.gather.recast).toBe(512);
		expect(second.work.exchange.recast).toBeGreaterThan(0);
		const committed = engine.portalTable();
		expect(committed).not.toBeNull();
		expect(second.work.portal.bytes).toBe(committed!.bytes);
		expect(second.work.portal.typedBytes).toBe(committed!.typedBytes);
		expect(second.work.portal.canonicalCharacters).toBe(committed!.canonicalCharacters);
		// The first batch (area table) used the base domain; the next batch samples
		// the learned histogram under a fresh committed epoch domain, separate from
		// the training rows that built that table.
		expect(first.work.portal.streamDomain).toBe('');
		expect(second.work.portal.streamDomain).toBe('h1');
		const third = await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: SOURCES,
			receivers: [RECEIVER],
			changes: world.take(),
			gatherRays: 512,
		});
		if (third === 'cancelled') throw new Error('cancelled');
		expect(third.work.portal.streamDomain).toBe('h2');
		// The adaptive histogram rebuilds a new table each batch, so a source edit
		// recasts when that measurement changed the pinned proposal; the exact key
		// unit test covers retention when the active proposal is unchanged.
	});

	it('qualifies a real gable opening and its wall hits against fresh integration', async () => {
		const root = gableRoom(
			[4, 3, 5],
			{ x: 2, sill: 1, width: 1, height: 1.2 },
			matte([0.5, 0.5, 0.5]),
			'gable/qualification',
		);
		// A screen covers half of the gable: sampled rays can hit a real wall and
		// must contribute its exitance, never an aperture substitute.
		root.add(panel([1.75, 1.5, 1.2], [0, 0, 1], 0.6, 1.5, matte([0.5, 0.5, 0.5])));
		const off: number[] = [];
		const area: number[] = [];
		const offBounce: number[] = [];
		const areaBounce: number[] = [];
		for (let seed = 1; seed <= 4; seed++) {
			const base = await gatherSky('off', seed, [RECEIVER], 2048, root);
			const guided = await gatherSky('area', seed, [RECEIVER], 2048, root);
			off.push(base.receivers.sky[0]!);
			area.push(guided.receivers.sky[0]!);
			offBounce.push(base.receivers.bounceOne[0]!);
			areaBounce.push(guided.receivers.bounceOne[0]!);
			expect(guided.work.portal.cells).toBeGreaterThan(0);
			expect(guided.work.portal.portalHits).toBeGreaterThan(0);
			expect(guided.work.exchange.rays).toBeGreaterThan(0);
		}
		const baseline = meanAndError(off);
		const guided = meanAndError(area);
		const baselineBounce = meanAndError(offBounce);
		const guidedBounce = meanAndError(areaBounce);
		expect(Math.abs(guided.mean - baseline.mean)).toBeLessThan(
			3 * Math.sqrt(baseline.error ** 2 + guided.error ** 2) + 1e-9,
		);
		expect(Math.abs(guidedBounce.mean - baselineBounce.mean)).toBeLessThan(
			3 * Math.sqrt(baselineBounce.error ** 2 + guidedBounce.error ** 2) + 1e-9,
		);
	});

	it('resumes a cancelled guided batch with the committed proposal identity', async () => {
		const root = room();
		const world = opticalWorld([root]);
		await world.install();
		const options = { patch: 0.75, rays: 64, maxRays: 64, seed: 13, portals: 'area' as const, portalShare: 0.5 };
		const engine = new DiffuseEngine(options);
		const reference = new DiffuseEngine(options);
		const firstChanges = world.take();
		const request = (changes: ReturnType<typeof world.take>) => ({
			reflectance: world.reflectance(),
			sources: SOURCES,
			receivers: [RECEIVER],
			changes,
			gatherRays: 512,
		});
		const cold = await engine.update(world.scene, request(firstChanges));
		if (cold === 'cancelled') throw new Error('cold cancelled');
		const referenceCold = await reference.update(world.scene, request(firstChanges));
		if (referenceCold === 'cancelled') throw new Error('reference cold cancelled');
		root.position.x += 0.01;
		root.updateMatrixWorld(true);
		await world.install();
		const edit = world.take();
		let checks = 0;
		const cancelled = await engine.update(world.scene, {
			...request(edit),
			shouldStop: () => checks++ >= 3,
		});
		expect(cancelled).toBe('cancelled');
		const resumed = await engine.update(world.scene, request(edit));
		const referenceNext = await reference.update(world.scene, request(edit));
		if (resumed === 'cancelled' || referenceNext === 'cancelled') throw new Error('cancelled');
		expect([...resumed.receivers.sky]).toEqual([...referenceNext.receivers.sky]);
		expect([...resumed.receivers.bounceOne]).toEqual([...referenceNext.receivers.bounceOne]);
		expect(resumed.work.gather.recast).toBe(referenceNext.work.gather.recast);
	});
});
