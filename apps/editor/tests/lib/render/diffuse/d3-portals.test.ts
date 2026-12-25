import { describe, expect, it } from 'vitest';
import {
	BoxGeometry,
	FrontSide,
	Group,
	Mesh,
	MeshLambertMaterial,
	PlaneGeometry,
	Shape,
	ShapeGeometry,
	Vector3,
} from 'three';
import type { CompiledPhysicalWall } from '@portfolio/layout-core/geometry';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import { buildPatchSet, emptyRow, extendRow } from '$lib/render/diffuse/exchange';
import { castRowsTogether } from '$lib/render/diffuse/row-blocks';
import {
	baselineBytes,
	emptyPairedStore,
	stageBaselines,
	type PairedRow,
} from '$lib/render/diffuse/paired';
import {
	apertureKey,
	buildPortalTable,
	emptyTable,
	newPortalStats,
	PortalGuide,
	portalCrossing,
	portalTop,
} from '$lib/render/diffuse/portal';
import { committedPortalEpoch } from '$lib/render/diffuse/portal-phase';
import { stream, streamForKey } from '$lib/render/diffuse/random';
import type { DiffuseSources, Receiver } from '$lib/render/diffuse/types';
import { transformAperture, wallApertures } from '$lib/render/layout-apertures';
import { validAperture } from '$lib/render/optics/scene';
import type { OpticalAperture } from '$lib/render/optics/types';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import type { PointHelp } from '$lib/render/diffuse/point-blocks';
import { createTileHelpers } from '$lib/render/transport/tile-helpers';
import { lateWorker } from '../g4/late-worker';
import { uniformSky } from './fixtures';
import { opticalWorld } from './world';

function matte(color = [0.6, 0.6, 0.6]): MeshLambertMaterial {
	const material = new MeshLambertMaterial({ side: FrontSide });
	material.color.setRGB(color[0]!, color[1]!, color[2]!);
	return material;
}

function panel(
	center: Vec3,
	normal: Vec3,
	width: number,
	height: number,
	material: MeshLambertMaterial,
) {
	const mesh = new Mesh(new PlaneGeometry(width, height), material);
	mesh.position.set(...center);
	mesh.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), new Vector3(...normal).normalize());
	return mesh;
}

type RoomOpening = { x: number; sill: number; width: number; height: number };

function openFloorPlan(
	size: Vec3,
	openings: readonly RoomOpening[],
	material: MeshLambertMaterial,
	apertures: readonly OpticalAperture[],
) {
	const [width, height, depth] = size;
	const root = new Group();
	const group = new Group();
	root.add(group);
	group.add(panel([width / 2, 0, depth / 2], [0, 1, 0], width, depth, material));
	group.add(panel([width / 2, height, depth / 2], [0, -1, 0], width, depth, material));
	group.add(panel([0, height / 2, depth / 2], [1, 0, 0], depth, height, material));
	group.add(panel([width, height / 2, depth / 2], [-1, 0, 0], depth, height, material));
	group.add(panel([width / 2, height / 2, depth], [0, 0, -1], width, height, material));
	const sorted = [...openings].sort((a, b) => a.x - b.x);
	let cursor = 0;
	for (const opening of sorted) {
		const left = opening.x - opening.width / 2;
		const right = opening.x + opening.width / 2;
		if (left > cursor)
			group.add(
				panel([(cursor + left) / 2, height / 2, 0], [0, 0, 1], left - cursor, height, material),
			);
		if (opening.sill > 0)
			group.add(
				panel([opening.x, opening.sill / 2, 0], [0, 0, 1], opening.width, opening.sill, material),
			);
		const top = opening.sill + opening.height;
		if (top < height)
			group.add(
				panel(
					[opening.x, (top + height) / 2, 0],
					[0, 0, 1],
					opening.width,
					height - top,
					material,
				),
			);
		cursor = Math.max(cursor, right);
	}
	if (cursor < width)
		group.add(
			panel([(cursor + width) / 2, height / 2, 0], [0, 0, 1], width - cursor, height, material),
		);
	const carrier = group.children[group.children.length - 1] as Mesh;
	(carrier.geometry.userData as { opticalApertures?: readonly OpticalAperture[] }).opticalApertures =
		apertures;
	return root;
}

function openingRecord(
	id: string,
	x: number,
	sill: number,
	width: number,
	height: number,
): OpticalAperture {
	return {
		id,
		center: [x, sill + height / 2, 0],
		tangent: [1, 0, 0],
		normal: [0, 0, 1],
		width,
		height,
		profile: null,
	};
}

function gableRecord(
	id: string,
	x: number,
	sill: number,
	width: number,
	height: number,
): OpticalAperture {
	return {
		id,
		center: [x, sill + height / 2, 0],
		tangent: [1, 0, 0],
		normal: [0, 0, 1],
		width,
		height,
		profile: [
			[-width / 2, 0],
			[0, height / 2],
			[width / 2, 0],
		],
	};
}

function gableRoom(
	size: Vec3,
	opening: RoomOpening,
	material: MeshLambertMaterial,
	id = 'gable/opening',
) {
	const root = openFloorPlan(size, [opening], material, [
		gableRecord(id, opening.x, opening.sill, opening.width, opening.height),
	]);
	const top = opening.sill + opening.height;
	const spring = opening.sill + opening.height / 2;
	const left = opening.x - opening.width / 2;
	const right = opening.x + opening.width / 2;
	const triangle = (a: [number, number], b: [number, number], c: [number, number]) => {
		const shape = new Shape();
		shape.moveTo(...a);
		shape.lineTo(...b);
		shape.lineTo(...c);
		shape.closePath();
		const mesh = new Mesh(new ShapeGeometry(shape), material);
		mesh.position.z = 1e-4;
		return mesh;
	};
	root.add(triangle([left, top], [opening.x, top], [left, spring]));
	root.add(triangle([opening.x, top], [right, top], [right, spring]));
	return root;
}

const GABLE = gableRecord('profile/gable', 2, 1, 1, 1.2);
const ORIGIN: Vec3 = [2, 1.5, 3];
const NORMAL: Vec3 = [0, 0, -1];
const ROOM: [number, number, number] = [4, 3, 5];
const WINDOW = openingRecord('room/window', 2, 1, 1, 1.2);
const RECEIVER: Receiver = { position: [2, 1.5, 3], normal: [0, 0, -1] };
const OTHER: Receiver = { position: [1, 1.2, 3], normal: [0, 0, -1] };
const SOURCES: DiffuseSources = { sky: uniformSky(1), lights: [], key: 'uniform-d3' };

function room() {
	return openFloorPlan(ROOM, [{ x: 2, sill: 1, width: 1, height: 1.2 }], matte([0.5, 0.5, 0.5]), [
		WINDOW,
	]);
}

const LAMPS: DiffuseSources['lights'] = [
	{ kind: 'point', key: 'lamp', position: [2.4, 2, 1], intensity: [300, 260, 220] },
	{ kind: 'distant', key: 'sun', direction: [0, 0.6, 0.8], irradiance: [900, 850, 800] },
];

function sphereIntegral(
	guide: PortalGuide,
	origin: Vec3,
	normal: Vec3,
	rows = 512,
	columns = 1024,
) {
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
	return integral;
}

describe('D3 exact opening profile support', () => {
	it('uses the physical gable area, samples only inside it, enforces the cosine floor and normalizes mixtures', () => {
		const table = emptyTable([GABLE], 4);
		expect(table.portals).toHaveLength(1);
		expect(table.portals.reduce((sum, entry) => sum + entry.area, 0)).toBeCloseTo(0.9, 9);

		const guide = new PortalGuide(table, { portal: 0.75, sky: 0 }, null, newPortalStats());
		const target: Vec3 = [1.55, 2.0, 0];
		const raw: Vec3 = [target[0] - ORIGIN[0], target[1] - ORIGIN[1], target[2] - ORIGIN[2]];
		const length = Math.hypot(...raw);
		const direction: Vec3 = [raw[0] / length, raw[1] / length, raw[2] / length];
		expect(portalCrossing(GABLE, ORIGIN, direction)).toBeNull();
		const cosine = direction[0] * NORMAL[0] + direction[1] * NORMAL[1] + direction[2] * NORMAL[2];
		expect(guide.density(ORIGIN, NORMAL, direction)).toBeCloseTo(0.25 * (cosine / Math.PI), 12);

		const trimmed = new PortalGuide(
			emptyTable([GABLE], 4),
			{ portal: 1, sky: 1 },
			null,
			newPortalStats(),
		);
		expect(trimmed.stats.portalShare).toBeCloseTo(0.75, 12);
		expect(trimmed.stats.skyShare).toBe(0);
		expect(trimmed.stats.cosineShare).toBeCloseTo(0.25, 12);

		const sample = stream(11, 'gable-profile');
		let portal = 0;
		let outside = 0;
		for (let k = 0; k < 20_000; k++) {
			const proposal = guide.propose(ORIGIN, NORMAL, sample, k);
			if (proposal.portal < 0) continue;
			portal++;
			const hit = portalCrossing(GABLE, ORIGIN, proposal.direction);
			if (!hit) outside++;
			else {
				expect(hit.v).toBeLessThanOrEqual(portalTop(GABLE, hit.u) + 1e-6);
				expect(hit.v).toBeGreaterThanOrEqual(-GABLE.height / 2 - 1e-6);
			}
		}
		expect(portal).toBeGreaterThan(5_000);
		expect(outside).toBe(0);

		const profileIntegral = sphereIntegral(guide, ORIGIN, NORMAL);
		expect(profileIntegral).toBeGreaterThan(0.97);
		expect(profileIntegral).toBeLessThan(1.03);
		const measured = buildPortalTable([GABLE], 4, [
			{ portal: 0, side: 0, u: -0.4, v: -0.4, direction: [0, 0, -1], weight: 2 },
			{ portal: 0, side: 0, u: -0.1, v: 0.2, direction: [0, 0, -1], weight: 1 },
		]);
		const histogram = new PortalGuide(measured, { portal: 0.75, sky: 0 }, null, newPortalStats());
		const measuredIntegral = sphereIntegral(histogram, ORIGIN, NORMAL);
		expect(measuredIntegral).toBeGreaterThan(0.97);
		expect(measuredIntegral).toBeLessThan(1.03);
	});

	it('binds exact keys and epochs to shares, sky source, measured content and bins', () => {
		const table = emptyTable([GABLE], 4);
		const a = new PortalGuide(table, { portal: 0.5, sky: 0 }, null, newPortalStats(), 'sky-a');
		const b = new PortalGuide(table, { portal: 0.75, sky: 0 }, null, newPortalStats(), 'sky-a');
		const c = new PortalGuide(table, { portal: 0.5, sky: 0 }, null, newPortalStats(), 'sky-b');
		expect(a.key).toBe(c.key);
		const d = new PortalGuide(table, { portal: 0.5, sky: 0.2 }, {} as never, newPortalStats(), 'sky-b');
		const e = new PortalGuide(table, { portal: 0.5, sky: 0.2 }, {} as never, newPortalStats(), 'sky-a');
		expect(a.key).not.toBe(b.key);
		expect(d.key).not.toBe(e.key);
		const guideA = new PortalGuide(table, { portal: 0.5, sky: 0 }, null, newPortalStats(), 'sky');
		const guideB = new PortalGuide(
			table,
			{ portal: 0.5 + 1e-12, sky: 0 },
			null,
			newPortalStats(),
			'sky',
		);
		expect(guideA.key).not.toBe(guideB.key);

		const base = buildPortalTable([GABLE], 4, [
			{ portal: 0, side: 0, u: 0, v: 0, direction: [0, 0, -1], weight: 1 },
		]);
		const same = buildPortalTable([GABLE], 4, [
			{ portal: 0, side: 0, u: 0, v: 0, direction: [0, 0, -1], weight: 1 },
		]);
		expect(same.key).toBe(base.key);
		expect(same.content).toBe(base.content);
		const changed = buildPortalTable([GABLE], 4, [
			{ portal: 0, side: 0, u: 0, v: 0, direction: [0, 0, -1], weight: 1 + 1e-10 },
		]);
		expect(changed.key).not.toBe(base.key);
		expect(changed.content).not.toBe(base.content);
		expect(committedPortalEpoch(base, 4, base)).toBe(4);
		expect(committedPortalEpoch(base, 4, changed)).toBe(5);
		expect(committedPortalEpoch(null, 0, base)).toBe(1);
		expect(committedPortalEpoch(base, 4, null)).toBe(0);

		const shifted = {
			...GABLE,
			center: [GABLE.center[0] + 1e-9, GABLE.center[1], GABLE.center[2]] as Vec3,
		};
		expect(apertureKey([shifted])).not.toBe(apertureKey([GABLE]));
		expect(streamForKey(7, 'receiver', '')(0, 0)).toBe(streamForKey(7, 'receiver', '')(0, 0));
		expect(streamForKey(7, 'receiver', 'h1')(0, 0)).not.toBe(
			streamForKey(7, 'receiver', 'h2')(0, 0),
		);

		const mixed = buildPortalTable([GABLE], 4, [
			{ portal: 0, side: 0, u: 0, v: 0, direction: [0, 0, -1], weight: 1 },
			{ portal: 0, side: 0, u: 0, v: 0, direction: [-0.8, 0, -0.6], weight: 1 },
		]);
		const entry = mixed.portals[0]!;
		const bins = new Set<number>();
		for (let i = 0; i < entry.samples[0].length; i++)
			if (entry.samples[0][i]! > 0) bins.add(i % 16);
		expect(bins.size).toBeGreaterThan(1);
		expect(entry.samples[0].reduce((sum, value) => sum + value, 0)).toBe(2);

	});
});

describe('D3 portal-guided sampling', () => {
	it('sums overlapping proposal densities and is unbiased under a skewed histogram', () => {
		const a = openingRecord('overlap/a', 1.75, 1, 1, 1);
		const b = openingRecord('overlap/b', 2.25, 1, 1, 1);
		const one = (apertures: readonly (typeof a)[]) =>
			new PortalGuide(emptyTable(apertures, 4), { portal: 0.75, sky: 0 }, null, newPortalStats());
		const direction = [0, 0, -1] as [number, number, number];
		expect(portalCrossing(a, ORIGIN, direction)).not.toBeNull();
		expect(portalCrossing(b, ORIGIN, direction)).not.toBeNull();
		const both = one([a, b]).density(ORIGIN, NORMAL, direction);
		expect(both).toBeCloseTo(
			0.5 * one([a]).density(ORIGIN, NORMAL, direction) +
				0.5 * one([b]).density(ORIGIN, NORMAL, direction),
			10,
		);

		const table = buildPortalTable([WINDOW], 4, [
			{ portal: 0, side: 0, u: 0.4, v: 0.4, direction: [0, 0, -1], weight: 10 },
		]);
		const guide = new PortalGuide(table, { portal: 0.75, sky: 0 }, null, newPortalStats());
		const area = 0.5 * 1.2;
		const samples = 128;
		let exact = 0;
		for (let j = 0; j < samples; j++)
			for (let i = 0; i < samples; i++) {
				const x = -0.5 + (i + 0.5) * (0.5 / samples);
				const y = -0.6 + (j + 0.5) * (1.2 / samples);
				const dx = 2 + x - ORIGIN[0];
				const dy = 1.6 + y - ORIGIN[1];
				const dz = 0 - ORIGIN[2];
				const distance = Math.hypot(dx, dy, dz);
				exact += -dz / distance / distance ** 2;
			}
		exact *= area / samples ** 2;
		const pseudo = (index: number, dimension: number) => {
			const value = Math.sin((index + 1) * (dimension + 1) * 12.9898) * 43758.5453;
			return value - Math.floor(value);
		};
		let estimate = 0;
		const count = 120_000;
		for (let k = 0; k < count; k++) {
			const proposal = guide.propose(ORIGIN, NORMAL, pseudo, k);
			const hit = portalCrossing(WINDOW, ORIGIN, proposal.direction);
			if (hit && hit.u < 0) estimate += proposal.weight;
		}
		estimate = (estimate / count) * Math.PI;
		expect(Math.abs(estimate - exact) / exact).toBeLessThan(0.02);
	});

	it('agrees with full-support integration and lowers variance across seeds', async () => {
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

	it('replays reordered receivers with identical per-key tuples', async () => {
		const forward = await gatherSky('area', 23, [RECEIVER, OTHER], 256, room(), false);
		const reversed = await gatherSky('area', 23, [OTHER, RECEIVER], 256, room(), true);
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

	it('casts the rays between patches with helpers, and keeps the very same ones', async () => {
		const root = room();
		const pane = new Mesh(
			new BoxGeometry(1, 1, 0.05),
			createOpticalSolidMaterial({
				transmittance: [0.3, 0.6, 0.9],
				distance: 0.05,
				refraction: { kind: 'constant', ior: 1.5 },
				roughness: 0,
			}),
		);
		pane.position.set(1.5, 1.2, 1.5);
		root.add(pane);
		root.updateMatrixWorld(true);
		const world = opticalWorld([root]);
		await world.install();
		const changes = world.take();
		const solve = async (help?: PointHelp) => {
			const engine = new DiffuseEngine({
				patch: 0.2,
				rays: 64,
				maxRays: 256,
				seed: 3,
				portals: 'area',
				portalShare: 0.5,
				skyShare: 0,
			});
			const result = await engine.update(world.scene, {
				reflectance: world.reflectance(),
				sources: { ...SOURCES, lights: LAMPS, key: 'lamps' },
				receivers: [],
				changes,
				pause: () => new Promise((resolve) => setTimeout(resolve)),
				...(help ? { help } : {}),
			});
			help?.end();
			if (result === 'cancelled') throw new Error('cancelled');
			const { milliseconds: _, ...work } = result.work;
			const { guideMilliseconds: __, ...portal } = work.portal!;
			return {
				kept: [...engine.retainedBuffers()].map((buffer) => new Uint8Array(buffer)),
				patches: result.patches,
				work: { ...work, portal },
			};
		};
		const alone = await solve();
		let asked = 0;
		let shaded = 0;
		let left = 40;
		const capacity = createOpticalCapacity();
		const pool = createTileHelpers({
			capacity,
			spawn: () => lateWorker(({ kind }) => {
				if (kind === 'row-block') asked++;
				if (kind === 'shadow-block') shaded++;
			}, () => asked % 3),
		});
		const help = pool.beginPoints(world.scene);
		// One that gives some of its blocks back.
		const together = await solve({
			...help,
			helpers: () =>
				help.helpers().map((helper) => ({
					...helper,
					get room() {
						return helper.room;
					},
					exchange: (request) =>
						left-- % 5 ? helper.exchange(request) : Promise.resolve(null),
				})),
		});
		expect(asked).toBeGreaterThan(10);
		expect(shaded).toBeGreaterThan(4);
		expect(together.patches).toEqual(alone.patches);
		expect(together.work).toEqual(alone.work);
		expect(together.kept.length).toBe(alone.kept.length);
		for (const [i, bytes] of alone.kept.entries())
			expect(Buffer.compare(bytes, together.kept[i]!)).toBe(0);

		// Rows that hold rays already go on from there, as when they are refined.
		const { set } = buildPatchSet(world.scene, 0.2, null);
		const table = emptyTable(world.scene.apertures, 4);
		const extended = async (shared: boolean) => {
			const guide = new PortalGuide(table, { portal: 0.5, sky: 0 }, null, newPortalStats());
			const work = { rays: 0, triangles: 0, uncertain: 0 };
			const rows = set.patches.map((patch, i) => {
				const row = emptyRow(patch.key);
				extendRow(world.scene, set, i, row, 16 + (i % 9), 3, 1e-4, work, guide);
				return row;
			});
			const count = 192;
			const helping = pool.beginPoints(world.scene);
			if (shared)
				await castRowsTogether({
					scene: world.scene,
					set,
					wanted: rows.map((row, index) => ({ index, row, count })),
					seed: 3,
					offset: 1e-4,
					guide,
					help: helping,
					checkpoint: () => new Promise((resolve) => setTimeout(resolve)),
					work,
				});
			const stored = rows.filter((row) => row.stored === count).length;
			for (const [i, row] of rows.entries())
				extendRow(world.scene, set, i, row, count, 3, 1e-4, work, guide);
			helping.end();
			return { stored, rows, work, counted: guide.stats };
		};
		const [own, helped] = [await extended(false), await extended(true)];
		expect(own.stored).toBe(0);
		expect(helped.stored).toBe(set.patches.length);
		expect({ ...helped, stored: 0 }).toEqual(own);
		pool.release();
		expect(capacity.stats().used.cpu).toBe(0);
	}, 60_000);

	it('measures a histogram after the first batch and pins it for the next', async () => {
		const world = opticalWorld([room()]);
		await world.install();
		const engine = new DiffuseEngine({
			patch: 2,
			rays: 16,
			maxRays: 16,
			seed: 3,
			portals: 'histogram',
			portalShare: 0.6,
		});
		const request = {
			reflectance: world.reflectance(),
			sources: SOURCES,
			receivers: [RECEIVER],
			changes: world.take(),
			gatherRays: 128,
		};
		const first = await engine.update(world.scene, request);
		if (first === 'cancelled') throw new Error('cancelled');
		expect(first.work.portal.portals).toBe(1);
		expect(first.work.portal.crossings).toBeGreaterThan(0);
		expect(first.work.portal.tableMilliseconds).toBeGreaterThanOrEqual(0);
		const second = await engine.update(world.scene, { ...request, changes: world.take() });
		if (second === 'cancelled') throw new Error('cancelled');
		expect(second.work.portal.mode).toBe('histogram');
		expect(second.work.gather.recast).toBe(128);
		expect(second.work.exchange.recast).toBeGreaterThan(0);
		const committed = engine.portalTable();
		expect(committed).not.toBeNull();
		expect(second.work.portal.bytes).toBe(committed!.bytes);
		expect(second.work.portal.typedBytes).toBe(committed!.typedBytes);
		expect(second.work.portal.canonicalCharacters).toBe(committed!.canonicalCharacters);
		expect(first.work.portal.streamDomain).toBe('');
		expect(second.work.portal.streamDomain).toBe('h1');
		const third = await engine.update(world.scene, { ...request, changes: world.take() });
		if (third === 'cancelled') throw new Error('cancelled');
		expect(third.work.portal.streamDomain).toBe('h2');
	});

	it('qualifies a real gable opening and its wall hits against fresh integration', async () => {
		const root = gableRoom(
			[4, 3, 5],
			{ x: 2, sill: 1, width: 1, height: 1.2 },
			matte([0.5, 0.5, 0.5]),
			'gable/qualification',
		);
		root.add(panel([1.75, 1.5, 1.2], [0, 0, 1], 0.6, 1.5, matte([0.5, 0.5, 0.5])));
		const off: number[] = [];
		const area: number[] = [];
		const offBounce: number[] = [];
		const areaBounce: number[] = [];
		for (let seed = 1; seed <= 4; seed++) {
			const base = await gatherSky('off', seed, [RECEIVER], 512, root);
			const guided = await gatherSky('area', seed, [RECEIVER], 512, root);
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

});

describe('D3 evaluated aperture conversion', () => {
	it('reads a real opening into the world frame, drops degenerate or pitched frames and transforms with the occurrence', () => {
		const [aperture] = wallApertures(
			{
				wallId: 'wall-a',
				openings: [{
					openingId: 'window', width: 2, height: 1.4, sillHeight: 0.9,
					center: { point: [3, 4], tangent: [2, 0], normal: [0, 3] },
					profileShape: { topBoundary: [[0, 1.4], [1, 1.1], [2, 1.4]] },
				}],
			} as unknown as CompiledPhysicalWall,
			10,
		)!;
		expect(aperture.id).toBe('wall-a\u0000window');
		expect(aperture.center).toEqual([3, 10 + 0.9 + 0.7, 4]);
		expect(aperture.tangent).toEqual([1, 0, 0]);
		expect(aperture.normal).toEqual([0, 0, 1]);
		expect(aperture.width).toBe(2);
		expect(aperture.height).toBe(1.4);
		expect(aperture.profile).toHaveLength(3);
		expect(aperture.profile![0]![0]).toBeCloseTo(-1, 12);
		expect(aperture.profile![0]![1]).toBeCloseTo(0.7, 12);
		expect(aperture.profile![1]![0]).toBeCloseTo(0, 12);
		expect(aperture.profile![1]![1]).toBeCloseTo(0.4, 12);
		expect(aperture.profile![2]![1]).toBeCloseTo(0.7, 12);

		const apertures = wallApertures(
			{
				wallId: 'wall-a',
				openings: [
					{ openingId: 'zero', width: 0, height: 1, sillHeight: 1, center: { point: [0, 0], tangent: [1, 0], normal: [0, 1] } },
					{ openingId: 'valid', width: 1, height: 1, sillHeight: 1, center: { point: [0, 0], tangent: [1, 0], normal: [0, 1] } },
				],
			} as unknown as CompiledPhysicalWall,
			0,
		);
		expect(apertures.map((entry) => entry.id)).toEqual(['wall-a\u0000valid']);

		const vertical = {
			id: 'vertical',
			center: [0, 1, 0] as [number, number, number],
			tangent: [1, 0, 0] as [number, number, number],
			normal: [0, 0, 1] as [number, number, number],
			width: 1,
			height: 1,
			profile: null,
		};
		expect(validAperture(vertical)).toBe(true);
		expect(validAperture({ ...vertical, normal: [0, Math.SQRT1_2, Math.SQRT1_2] })).toBe(false);
		expect(validAperture({ ...vertical, tangent: [Math.SQRT1_2, Math.SQRT1_2, 0] })).toBe(false);

		const moved = transformAperture(
			{
				id: 'a',
				center: [1, 2, 0],
				tangent: [1, 0, 0],
				normal: [0, 0, 1],
				width: 1,
				height: 1,
				profile: null,
			},
			[10, 0, 0],
			[0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1],
		);
		expect(moved.center[0]).toBeCloseTo(10, 12);
		expect(moved.center[1]).toBeCloseTo(2, 12);
		expect(moved.center[2]).toBeCloseTo(-1, 12);
		expect(moved.tangent[0]).toBeCloseTo(0, 12);
		expect(moved.tangent[2]).toBeCloseTo(-1, 12);
		expect(moved.normal[0]).toBeCloseTo(1, 12);
	});
});

function syntheticRow(key: string, n: number): { row: PairedRow } {
	return {
		row: {
			key,
			cast: n,
			target: new Int32Array(n).fill(-1),
			distance: new Float32Array(n).fill(Infinity),
			origin: new Float32Array(n * 3),
			direction: new Float32Array(n * 3).fill(1),
			transmission: new Float32Array(n * 3).fill(1),
			weight: new Float32Array(n).fill(1),
		},
	};
}

function pairedTuple(result: DiffuseResult) {
	return [
		...result.receivers.sky,
		...result.receivers.bounceOne,
		...result.receivers.remaining,
	];
}

async function gatherSky(
	portals: 'off' | 'area',
	seed: number,
	receivers: readonly Receiver[] = [RECEIVER],
	gatherRays = 512,
	root = room(),
	chunked = false,
) {
	const world = opticalWorld([root]);
	await world.install();
	const engine = new DiffuseEngine({
		patch: 2,
		rays: 16,
		maxRays: 16,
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

function meanAndError(values: readonly number[]) {
	const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
	if (values.length < 2) return { mean, error: Infinity };
	const variance =
		values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
	return { mean, error: Math.sqrt(variance / values.length) };
}

async function setupPaired(paired: 'off' | 'research') {
	const root = room();
	const world = opticalWorld([root]);
	await world.install();
	const engine = new DiffuseEngine({
		patch: 2,
		rays: 16,
		maxRays: 16,
		seed: 2,
		paired,
		pairedBudgetBytes: 2 * 1024 * 1024,
	});
	const request = (
		changes: ReturnType<typeof world.take>,
		receivers: readonly Receiver[] = [RECEIVER],
		extra: Partial<Parameters<DiffuseEngine['update']>[1]> = {},
	) => ({
		reflectance: world.reflectance(),
		sources: SOURCES,
		receivers,
		changes,
		gatherRays: 64,
		...extra,
	});
	return { root, world, engine, request };
}

describe('D3 paired-estimator retirement and baseline lifecycle', () => {
	it('stages snapshots atomically within the byte cap and never mutates the previous one', () => {
		const first = new Float64Array(12);
		const rest = new Float64Array(12);
		const radiance = () => [1, 1, 1] as [number, number, number];
		const rowA = syntheticRow('receiver|a', 4);
		const rowB = syntheticRow('receiver|b', 4);
		const one = baselineBytes(4);
		const stage = (rows: { row: PairedRow }[], epoch: number, cap: number) =>
			stageBaselines(rows, first, rest, radiance, undefined, epoch, '', '', 0, cap);
		expect(one).toBeGreaterThan(0);
		const old = stage([rowA], 1, one);
		const oldMap = old.baselines;
		const oldBytes = old.bytes;
		const next = stage([rowB], 2, one);
		expect(old.bytes).toBe(oldBytes);
		expect(old.baselines).toBe(oldMap);
		expect(old.baselines.has('receiver|a')).toBe(true);
		expect(next.baselines.has('receiver|b')).toBe(true);
		expect(next.baselines.has('receiver|a')).toBe(false);
		expect(old.baselines.has('receiver|b')).toBe(false);

		const capped = stage([rowA, rowB], 3, one * 2 - 1);
		expect(capped.bytes).toBeLessThanOrEqual(one * 2 - 1);
		expect(capped.baselines.size).toBe(1);
		expect(capped.evicted).toBe(1);
		const oversized = stage([rowA], 3, 1);
		expect(oversized.bytes).toBe(0);
		expect(oversized.baselines.size).toBe(0);
		expect(oversized.evicted).toBe(1);
		expect(emptyPairedStore(1).bytes).toBe(0);
	});

	it('never changes receiver values, cleans departed receivers and reuses one snapshot', async () => {
		const research = await setupPaired('research');
		const coldA = await research.engine.update(research.world.scene, research.request(research.world.take()));
		if (coldA === 'cancelled') throw new Error('cancelled');
		research.root.position.x += 0.01;
		research.root.updateMatrixWorld(true);
		await research.world.install();
		const editedA = await research.engine.update(research.world.scene, research.request(research.world.take()));
		if (editedA === 'cancelled') throw new Error('cancelled');

		const off = await setupPaired('off');
		const coldB = await off.engine.update(off.world.scene, off.request(off.world.take()));
		if (coldB === 'cancelled') throw new Error('cancelled');
		off.root.position.x += 0.01;
		off.root.updateMatrixWorld(true);
		await off.world.install();
		const editedB = await off.engine.update(off.world.scene, off.request(off.world.take()));
		if (editedB === 'cancelled') throw new Error('cancelled');
		expect(pairedTuple(editedA)).toEqual(pairedTuple(editedB));
		expect(editedA.labels).not.toContain('paired-estimate');
		expect(editedA.work.paired.mode).toBe('research');
		expect(editedA.work.paired.baselines).toBe(1);
		expect(editedB.work.paired.mode).toBe('off');
		expect(editedB.work.paired.baselines).toBe(0);

		const both = await research.engine.update(research.world.scene, research.request(research.world.take(), [RECEIVER, OTHER]));
		if (both === 'cancelled') throw new Error('cancelled');
		expect(both.work.paired.baselines).toBe(2);
		const bothBytes = both.work.paired.baselineBytes;
		expect(bothBytes).toBeGreaterThan(0);
		const one = await research.engine.update(research.world.scene, research.request(research.world.take(), [RECEIVER]));
		if (one === 'cancelled') throw new Error('cancelled');
		expect(one.work.paired.baselines).toBe(1);
		expect(one.work.paired.baselineBytes).toBeLessThan(bothBytes);
		expect(one.work.paired.baselineRays).toBe(64);
		const again = await research.engine.update(research.world.scene, research.request(research.world.take(), [RECEIVER]));
		if (again === 'cancelled') throw new Error('cancelled');
		expect(again.work.paired.baselines).toBe(1);
		expect(again.work.paired.baselineBytes).toBe(one.work.paired.baselineBytes);
		expect(again.work.paired.baselineRays).toBe(64);
	});

	it('commits baselines atomically and resumes equally after cancellation past preparation', async () => {
		const reference = await setupPaired('research');
		const target = await setupPaired('research');
		const coldRef = await reference.engine.update(
			reference.world.scene,
			reference.request(reference.world.take()),
		);
		const coldTarget = await target.engine.update(
			target.world.scene,
			target.request(target.world.take()),
		);
		if (coldRef === 'cancelled' || coldTarget === 'cancelled') throw new Error('cold cancelled');
		expect(coldRef.work.paired.baselines).toBe(1);
		expect(coldTarget.work.paired.baselines).toBe(1);
		reference.root.position.x += 0.01;
		reference.root.updateMatrixWorld(true);
		await reference.world.install();
		target.root.position.x += 0.01;
		target.root.updateMatrixWorld(true);
		await target.world.install();
		const refChanges = reference.world.take();
		const targetChanges = target.world.take();
		let pauses = 0;
		const referenceEdit = await reference.engine.update(
			reference.world.scene,
			reference.request(refChanges, [RECEIVER], {
				slice: -1,
				pause: async () => {
					pauses++;
				},
			}),
		);
		if (referenceEdit === 'cancelled') throw new Error('reference cancelled');
		expect(pauses).toBeGreaterThan(0);
		let targetPauses = 0;
		const stopped = await target.engine.update(
			target.world.scene,
			target.request(targetChanges, [RECEIVER], {
				slice: -1,
				pause: async () => {
					targetPauses++;
				},
				shouldStop: () => targetPauses >= pauses,
			}),
		);
		expect(stopped).toBe('cancelled');
		expect(targetPauses).toBe(pauses);
		const resumed = await target.engine.update(
			target.world.scene,
			target.request(targetChanges, [RECEIVER]),
		);
		if (resumed === 'cancelled') throw new Error('resume cancelled');
		expect(pairedTuple(resumed)).toEqual(pairedTuple(referenceEdit));
		expect(resumed.work.paired.baselines).toBe(referenceEdit.work.paired.baselines);
		expect(resumed.work.paired.baselineBytes).toBe(referenceEdit.work.paired.baselineBytes);
		expect(resumed.work.paired.baselineRays).toBe(referenceEdit.work.paired.baselineRays);
	});
});
