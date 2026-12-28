/**
 * D1 retained-product witnesses: the packed display bank and its cache
 * invalidation, the worker host and transfer surfaces, publication safety,
 * retention-domain boundaries, the byte ledger and retained uncertainty.
 */
import { describe, expect, it } from 'vitest';
import { BoxGeometry, DataUtils, Mesh } from 'three';
import type { Vec3 } from '$lib/render/atmosphere/types';
import type { DisplayLevel, DisplayRequest } from '$lib/render/diffuse/display';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import { createDiffuseHost, resultTransfers, type DiffuseJob, type DiffuseOutcome } from '$lib/render/diffuse/host';
import { POINT_OVERHEAD } from '$lib/render/diffuse/memory';
import { RETENTION_EXTENT, retentionDomain, segmentHits } from '$lib/render/diffuse/retention';
import {
	emptyShadow,
	setShadowValue,
	shadowEnd,
	shadowValue,
} from '$lib/render/diffuse/sources';
import type { DiffuseLight, DiffuseSources, Receiver } from '$lib/render/diffuse/types';
import { directionSet } from '$lib/render/diffuse/directions';
import {
	hemisphereOf,
	pointBlockSteps,
	type PointHelp,
	type PointHelper,
	type PointOccurrences,
} from '$lib/render/diffuse/point-blocks';
import { rowBlockSteps } from '$lib/render/diffuse/row-blocks';
import { shadowBlockSteps } from '$lib/render/diffuse/shadow-blocks';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { createTileHelpers } from '$lib/render/transport/tile-helpers';
import { lateWorker } from '../g4/late-worker';
import { registerOpticalEntity, registerOpticalStandIn } from '$lib/render/optics/identity';
import { tileOffset } from '$lib/render/skylight/atlas';
import { directions, IRRADIANCE_SIZE, paddedOctTile } from '$lib/render/skylight/sampling';
import { card, group, lambert, sealedRoom, uniformSky } from './fixtures';
import { opticalWorld } from './world';

const fromHalf = DataUtils.fromHalfFloat;
const point = (position: [number, number, number], i: number): DiffuseSources => ({
	sky: null, lights: [{ kind: 'point', key: 'p', position, intensity: [i, i, i] }], key: 'point',
});
const NORMALS = paddedOctTile(IRRADIANCE_SIZE);
const STRIDE = IRRADIANCE_SIZE + 2;

function decode(irradiance: Uint16Array, exponent: number, site: number, texel: number): Vec3 {
	const o = 4 * tileOffset(site, texel, STRIDE);
	const s = 2 ** -exponent;
	return [fromHalf(irradiance[o]!) * s, fromHalf(irradiance[o + 1]!) * s, fromHalf(irradiance[o + 2]!) * s];
}

/** Worst relative difference of two packed banks (colour channels only). */
function close(a: Uint16Array, b: Uint16Array) {
	expect(a.length).toBe(b.length);
	let worst = 0;
	for (let i = 0; i < a.length; i++)
		if (i % 4 !== 3 && fromHalf(b[i]!) > 0)
			worst = Math.max(worst, Math.abs(fromHalf(a[i]!) / fromHalf(b[i]!) - 1));
	return worst;
}

function scene() {
	const floor = card([0, 0, 0], [0, 1, 0], 4, lambert([0.7, 0.5, 0.3]));
	const wall = card([0, 1.5, -1.5], [0, 0, 1], 3, lambert(0.8));
	const blocker = card([1.2, 0.8, 0.5], [1, 0, 0], 1, lambert(0.6));
	return { root: group(floor, wall, blocker), wall, blocker };
}

const SOURCES: DiffuseSources = {
	sky: uniformSky(400),
	lights: [{ kind: 'point', key: 'p', position: [0.5, 2.2, 0.4], intensity: [300, 260, 220] }],
	key: 'sky+point',
};
/** Analytic sky visibility of `scene()` (any side of any card blocks). */
function open(o: Vec3, d: Vec3) {
	const along = (axis: number, plane: number) => (d[axis]! === 0 ? -1 : (plane - o[axis]!) / d[axis]!);
	const at = (t: number, axis: number) => o[axis]! + t * d[axis]!;
	let t = along(1, 0);
	if (t > 0 && Math.abs(at(t, 0)) <= 2 && Math.abs(at(t, 2)) <= 2) return 0;
	t = along(2, -1.5);
	if (t > 0 && Math.abs(at(t, 0)) <= 1.5 && at(t, 1) >= 0 && at(t, 1) <= 3) return 0;
	t = along(0, 1.2);
	if (t > 0 && at(t, 1) >= 0.3 && at(t, 1) <= 1.3 && at(t, 2) >= 0 && at(t, 2) <= 1) return 0;
	return 1;
}

const SITES: Vec3[] = [
	// Off the round coordinates where LF texel centres graze card edges exactly.
	[0.013, 0.613, 0.021], [-0.787, 1.193, -0.611], [0.611, 0.307, 1.093],
];

describe('D1 display bank', () => {
	it('packs open-sky πL and matches the independent receiver gather component by component', async () => {
		const skyWorld = opticalWorld([group(card([50, 0, 50], [0, 1, 0], 1, lambert(0.5)))]);
		await skyWorld.install();
		const skyEngine = new DiffuseEngine({ rays: 64, maxRays: 64 });
		for (const level of ['coarse', 'fine'] as const) {
			const result = await skyEngine.update(skyWorld.scene, {
				reflectance: skyWorld.reflectance(),
				sources: { sky: uniformSky(10), lights: [], key: 'sky' },
				receivers: [], changes: skyWorld.take(),
				display: { level, sites: [[0, 0, 0], null], charts: null, sky: uniformSky(10) },
			});
			if (result === 'cancelled') throw new Error('cancelled');
			const display = result.display!;
			for (let t = 0; t < NORMALS.length; t++) {
				for (const v of decode(display.irradiance, display.exponent, 0, t))
					expect(Math.abs(v / (Math.PI * 10) - 1)).toBeLessThan(2e-3);
				expect(decode(display.irradiance, display.exponent, 1, t)).toEqual([0, 0, 0]);
			}
		}

		const { root } = scene();
		const world = opticalWorld([root]);
		await world.install();
		const displaySites = SITES.slice(0, 1);
		const texels = [0, 27, 63];
		const receivers: Receiver[] = displaySites.flatMap((position) =>
			texels.map((t) => ({ position, normal: NORMALS[t]! })),
		);
		const result = await new DiffuseEngine({ rays: 256, maxRays: 256, offset: 0 }).update(world.scene, {
			reflectance: world.reflectance(), sources: SOURCES, receivers, changes: world.take(),
			gatherRays: 16384,
			display: { level: 'fine', sites: displaySites, charts: null, sky: SOURCES.sky, components: true },
		});
		if (result === 'cancelled') throw new Error('cancelled');
		const c = result.display!.components!;
		expect(c.normals).toBe(displaySites.length * NORMALS.length);
		const errors: Record<string, number[]> = { sky: [], bounceOne: [], remaining: [] };
		displaySites.forEach((_, s) =>
			texels.forEach((t, j) => {
				const r = s * texels.length + j;
				const d = s * NORMALS.length + t;
				for (let ch = 0; ch < 3; ch++) {
					const total = result.receivers.sky[r * 3 + ch]! + result.receivers.bounceOne[r * 3 + ch]! + result.receivers.remaining[r * 3 + ch]!;
					for (const part of ['sky', 'bounceOne', 'remaining'] as const)
						errors[part]!.push(Math.abs(c[part][d * 3 + ch]! - result.receivers[part][r * 3 + ch]!) / total);
				}
				// The packed total is the sum of the three components.
				const total = decode(result.display!.irradiance, result.display!.exponent, s, t);
				for (let ch = 0; ch < 3; ch++) {
					const sum = c.sky[d * 3 + ch]! + c.bounceOne[d * 3 + ch]! + c.remaining[d * 3 + ch]!;
					expect(Math.abs(total[ch]! / sum - 1)).toBeLessThan(2e-3);
				}
			}),
		);
		const worst = Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, Math.max(...v)]));
		// Matched directions: the display's sky is LF's own quadrature of the analytic
		// visibility, so casting, packing and weights are exact.
		displaySites.forEach((site, s) =>
			NORMALS.forEach((n, t) => {
				let reference = 0;
				for (const { direction: d, omega } of directions)
					reference += Math.max(0, n[0] * d[0] + n[1] * d[1] + n[2] * d[2]) * omega * open(site, d);
				expect(Math.abs(c.sky[(s * NORMALS.length + t) * 3]! - 400 * reference)).toBeLessThan(1e-6 * 400 * Math.PI);
			}),
		);
		// Against the independent MC gather (16384 cosine rays) the reflected parts agree
		// within 2 % of the displayed total. Sky is proved exact by the matched check above.
		expect(worst.bounceOne).toBeLessThan(0.02);
		expect(worst.remaining).toBeLessThan(0.02);
		expect(worst.sky).toBeGreaterThan(0);
	});

	it('is the same whoever casts its rays', async () => {
		const { root } = scene();
		const pane = new Mesh(
			new BoxGeometry(1.4, 1.4, 0.05),
			createOpticalSolidMaterial({ transmittance: [0.3, 0.6, 0.9], distance: 0.05, refraction: { kind: 'constant', ior: 1.5 }, roughness: 0 }),
		);
		pane.position.set(-0.6, 1, 0.7);
		root.add(pane);
		root.updateMatrixWorld(true);
		const world = opticalWorld([root]);
		await world.install();
		const changes = world.take();
		const sites: Vec3[] = Array.from({ length: 150 }, (_, i) => [
			0.013 + (i % 10) * 0.17 - 0.8, 0.313 + ((i / 10) | 0) * 0.09, 1.021 - (i % 7) * 0.13,
		]);
		const gather = async (help?: PointHelp) => {
			const engine = new DiffuseEngine({ rays: 64, maxRays: 64 });
			const result = await engine.update(world.scene, {
				reflectance: world.reflectance(), sources: SOURCES, receivers: [], changes,
				display: { level: 'fine', sites, charts: null, sky: SOURCES.sky },
				pause: () => new Promise((resolve) => setTimeout(resolve)),
				...(help ? { help } : {}),
			});
			help?.end();
			if (result === 'cancelled') throw new Error('cancelled');
			return { display: result.display, points: engine.displayRetained('fine')!.state.points };
		};
		const alone = await gather();
		let asked = 0;
		const capacity = createOpticalCapacity();
		const pool = createTileHelpers({
			capacity,
			spawn: () => lateWorker((message) => (asked += message.kind === 'point-block' ? 1 : 0), () => asked % 3),
		});
		const together = await gather(pool.beginPoints(world.scene));
		expect(asked).toBeGreaterThan(5);
		expect([...alone.points.values()].some((rays) => rays.transmission.size > 0)).toBe(true);
		expect(together).toEqual(alone);
		pool.release();
		expect(capacity.stats().used.cpu).toBe(0);
	});

	it('casts what an edit made stale with whoever helps, and gets what one engine casts alone', async () => {
		const run = async (help?: (scene: Parameters<ReturnType<typeof createTileHelpers>['beginPoints']>[0]) => PointHelp) => {
			const { root, blocker, wall } = scene();
			const floor = root.children[0]!;
			const glass = new Mesh(
				new BoxGeometry(1.4, 1.4, 0.05),
				createOpticalSolidMaterial({ transmittance: [0.3, 0.6, 0.9], distance: 0.05, refraction: { kind: 'constant', ior: 1.5 }, roughness: 0 }),
			);
			glass.position.set(-0.6, 1, 0.7);
			root.add(glass);
			root.updateMatrixWorld(true);
			const world = opticalWorld([root]);
			await world.install();
			const engine = new DiffuseEngine({ rays: 64, maxRays: 64 });
			const sites: Vec3[] = Array.from({ length: 480 }, (_, i) => [
				0.013 + (i % 10) * 0.17 - 0.8, 0.313 + ((i / 10) | 0) * 0.03, 1.021 - (i % 7) * 0.13,
			]);
			const show = async (helper?: PointHelp) => {
				const result = await engine.update(world.scene, {
					reflectance: world.reflectance(), sources: SOURCES, receivers: [], changes: world.take(),
					display: { level: 'fine', sites, charts: null, sky: SOURCES.sky },
					pause: () => new Promise((resolve) => setTimeout(resolve)),
					...(helper ? { help: helper } : {}),
				});
				helper?.end();
				if (result === 'cancelled') throw new Error('cancelled');
				return result;
			};
			await show();
			wall.position.z -= 0.2;
			floor.position.y -= 0.1;
			blocker.position.x += 0.3;
			glass.position.x += 0.4;
			await world.install();
			const moved = await show(help?.(world.scene));
			return { display: moved.display!, points: engine.displayRetained('fine')!.state.points };
		};
		const alone = await run();
		let asked = 0;
		const pool = createTileHelpers({
			capacity: createOpticalCapacity(),
			spawn: () => lateWorker((message) => (asked += message.kind === 'point-block' ? 1 : 0), () => asked % 3),
		});
		const together = await run((of) => pool.beginPoints(of));
		pool.release();
		expect(asked).toBeGreaterThan(5);
		expect(alone.display.stats.recast).toBeGreaterThan(0);
		expect(alone.display.stats.retained).toBeGreaterThan(0);
		expect(together).toEqual(alone);
	}, 120_000);

	it('rounds an edited World as it does a new one, when whoever casts has a rounding of its own', async () => {
		const { root, blocker } = scene();
		const world = opticalWorld([root]);
		await world.install();
		const sites: Vec3[] = Array.from({ length: 40 }, (_, i) => [0.013 + (i % 10) * 0.17 - 0.8, 0.313 + ((i / 10) | 0) * 0.3, 0.6]);
		const cast = { rows: 0, stale: 0, shadows: 0, staleShadows: 0, points: 0 };
		/** Rounds so coarsely that a ray cast by anyone else shows in the light. */
		const coarse = (): PointHelp => {
			let patches: PointOccurrences = new Map();
			const run = <T>(steps: Generator<void, T, void>) => {
				for (;;) {
					const step = steps.next();
					if (step.done) return step.value;
				}
			};
			const more = (values: Float32Array) => values.forEach((v, i) => (values[i] = v * 1.01));
			const helper: PointHelper = {
				alone: true,
				room: 4,
				async cast(request) {
					const block = run(pointBlockSteps(world.scene, patches, request, hemisphereOf(directionSet(request.stride))));
					cast.points++;
					more(block.distance);
					return block;
				},
				async exchange(request) {
					const block = run(rowBlockSteps(world.scene, patches, request));
					cast[request.rows[0]!.places ? 'stale' : 'rows']++;
					more(block.weight);
					return block;
				},
				async shadows(request) {
					const block = run(shadowBlockSteps(world.scene, request));
					cast[request.samples ? 'staleShadows' : 'shadows']++;
					for (const row of block.rows) more(row.value);
					return block;
				},
			};
			return { fewest: 1, open: (occurrences) => void (patches = occurrences), helpers: () => [helper], end() {} };
		};
		const solve = async (engine: DiffuseEngine) => {
			const result = await engine.update(world.scene, {
				reflectance: world.reflectance(), sources: SOURCES, receivers: [], changes: world.take(),
				display: { level: 'fine', sites, charts: null, sky: SOURCES.sky },
				pause: () => new Promise((resolve) => setTimeout(resolve)),
				help: coarse(),
			});
			if (result === 'cancelled') throw new Error('cancelled');
			return { ...result, points: engine.displayRetained('fine')!.state.points };
		};
		// Solved until nothing is left of where the solver started.
		const options = { rays: 64, maxRays: 128, tolerance: 1e-13, maxSweeps: 1000 };
		const engine = new DiffuseEngine(options);
		await solve(engine);
		expect(cast).toMatchObject({ stale: 0, staleShadows: 0 });
		blocker.position.x += 0.3;
		await world.install();
		const edited = await solve(engine);
		expect(cast.stale).toBeGreaterThan(0);
		expect(cast.staleShadows).toBeGreaterThan(0);
		expect(edited.work.exchange.retained).toBeGreaterThan(0);
		const fresh = await solve(new DiffuseEngine(options));
		// Every sample and every ray of the exchange, exactly; the light as far as it is solved.
		expect(edited.patches.keys).toEqual(fresh.patches.keys);
		expect(edited.patches.h0).toEqual(fresh.patches.h0);
		expect(edited.operator).toEqual(fresh.operator);
		for (const [i, light] of fresh.patches.b.entries()) expect(Math.abs(edited.patches.b[i]! - light)).toBeLessThanOrEqual(1e-10 * light);
		expect(edited.display!.irradiance).toEqual(fresh.display!.irradiance);
		for (const [key, { distance }] of fresh.points) expect(edited.points.get(key)!.distance).toEqual(distance);
	}, 60_000);

	it('keeps the rays of a display that was stopped, and ends with the same light', async () => {
		const { root } = scene();
		const world = opticalWorld([root]);
		await world.install();
		const changes = world.take();
		const sites: Vec3[] = Array.from({ length: 300 }, (_, i) => [
			0.013 + (i % 10) * 0.17 - 0.8, 0.313 + ((i / 10) | 0) * 0.05, 1.021 - (i % 7) * 0.13,
		]);
		const capacity = createOpticalCapacity();
		const open = async () => {
			const engine = new DiffuseEngine({ rays: 64, maxRays: 64 });
			const request = {
				reflectance: world.reflectance(), sources: SOURCES, receivers: [], slice: 0,
				pause: () => new Promise<void>((resolve) => setTimeout(resolve)),
			};
			await engine.update(world.scene, { ...request, changes });
			return (more: { shouldStop?: () => boolean; help?: PointHelp } = {}) => engine.update(world.scene, {
				...request, changes: [], same: true, ...more,
				display: { level: 'fine', sites, charts: null, sky: SOURCES.sky, components: true },
			});
		};
		const whole = await (await open())() as DiffuseResult;
		for (const shared of [false, true]) {
			const show = await open();
			const pool = createTileHelpers({ capacity, spawn: () => lateWorker(() => {}, () => 1) });
			const help = () => (shared ? { help: pool.beginPoints(world.scene) } : {});
			let looks = 0;
			// Shared work looks up less often, but its last looks come when all rays are cast.
			expect(await show({ ...help(), shouldStop: () => ++looks > (shared ? 40 : 150) })).toBe('cancelled');
			const rest = await show(help()) as DiffuseResult;
			expect(rest.display!.stats.rays).toBeGreaterThan(0);
			expect(rest.display!.stats.rays).toBeLessThan(whole.display!.stats.rays);
			expect(rest.display!.irradiance).toEqual(whole.display!.irradiance);
			expect(rest.display!.components).toEqual(whole.display!.components);
			pool.release();
		}
	});

	it('keeps the rays of the light before when the display of new light is stopped', async () => {
		const { root, blocker } = scene();
		const world = opticalWorld([root]);
		await world.install();
		const sites: Vec3[] = Array.from({ length: 90 }, (_, i) => [
			0.013 + (i % 10) * 0.17 - 0.8, 0.313 + ((i / 10) | 0) * 0.05, 1.021 - (i % 7) * 0.13,
		]);
		const display: DisplayRequest = { level: 'fine', sites, charts: null, sky: SOURCES.sky };
		const later = { ...SOURCES, key: 'an hour later' };
		const capacity = createOpticalCapacity();
		const asked = (more: object) => ({
			reflectance: world.reflectance(), sources: later, receivers: [], changes: [], slice: 0,
			pause: () => new Promise<void>((resolve) => setTimeout(resolve)), ...more,
		});
		const first = world.take();
		for (const moved of [false, true])
			for (const shared of [false, true]) {
				const engine = new DiffuseEngine({ rays: 64, maxRays: 64 });
				const all = await engine.update(world.scene, asked({ sources: SOURCES, changes: first, display })) as DiffuseResult;
				blocker.position.x += moved ? 0.4 : 0;
				await world.install();
				await engine.update(world.scene, asked({ changes: world.take() }));
				const pool = createTileHelpers({ capacity, spawn: () => lateWorker(() => {}, () => 1) });
				const help = () => (shared ? { help: pool.beginPoints(world.scene) } : {});
				// Stopped at once, and stopped underway.
				for (const most of [2, 40]) {
					let looks = 0;
					expect(await engine.update(world.scene, asked({ ...help(), same: true, display, shouldStop: () => ++looks > most }))).toBe('cancelled');
				}
				const rest = await engine.update(world.scene, asked({ ...help(), same: true, display })) as DiffuseResult;
				const fresh = await new DiffuseEngine({ rays: 64, maxRays: 64 }).update(world.scene, asked({ display })) as DiffuseResult;
				if (moved) expect(rest.display!.stats.rays).toBeLessThan(0.5 * all.display!.stats.rays);
				else expect(rest.display!.stats.rays).toBe(0);
				expect(rest.display!.stats.retained + rest.display!.stats.rays).toBe(all.display!.stats.rays);
				expect(close(rest.display!.irradiance, fresh.display!.irradiance)).toBeLessThan(2e-3);
				pool.release();
				if (moved) blocker.position.x -= 0.4;
				await world.install();
				world.take();
			}
	});

	it('ends as a new engine does, whatever becomes of the patches between two stops', async () => {
		const parts = () => {
			const made = {
				floor: card([0, 0, 0], [0, 1, 0], 4, lambert([0.7, 0.5, 0.3])),
				wall: card([0, 1.5, -1.5], [0, 0, 1], 3, lambert(0.8)),
				blocker: card([1.2, 0.8, 0.5], [1, 0, 0], 1, lambert(0.6)),
				side: card([-1.6, 1, 0.2], [1, 0, 0], 1.5, lambert([0.2, 0.6, 0.4])),
			};
			for (const [name, mesh] of Object.entries(made)) registerOpticalEntity(mesh, name);
			return made;
		};
		type Parts = ReturnType<typeof parts>;
		type Edit = (root: ReturnType<typeof group>, parts: Parts) => void;
		const only = (...names: (keyof Parts)[]): Edit => (root, all) => {
			root.clear();
			for (const name of names) root.add(all[name]);
		};
		const all: Edit = only('floor', 'wall', 'blocker', 'side');
		const journeys: Record<string, readonly Edit[]> = {
			removal: [only('wall', 'blocker', 'side')],
			'removal down to one': [only('side')],
			insertion: [only('wall', 'side'), only('floor', 'wall', 'side')],
			reorder: [only('side', 'blocker', 'wall', 'floor')],
			moved: [(_, { wall }) => void (wall.position.z -= 0.3)],
			'removal, then insertion elsewhere': [only('blocker', 'side'), only('side', 'floor', 'blocker')],
			'moved between stops': [
				(_, { blocker }) => void (blocker.position.x -= 0.5),
				only('wall', 'blocker'),
				(_, { blocker }) => void (blocker.position.x += 0.9),
			],
			undo: [only('side'), all],
		};
		const sites: Vec3[] = Array.from({ length: 24 }, (_, i) => [
			0.013 + (i % 10) * 0.17 - 0.8, 0.313 + ((i / 10) | 0) * 0.5, 1.021 - (i % 7) * 0.13,
		]);
		const display: DisplayRequest = { level: 'fine', sites, charts: null, sky: SOURCES.sky };
		const options = { rays: 32, maxRays: 32, tolerance: 1e-13, maxSweeps: 1000 };
		const kinds = new Set<string>();
		let turn = 0;
		for (const [name, edits] of Object.entries(journeys))
			for (const shared of [false, true]) {
				turn++;
				for (const stops of [[0], [2, 3], [30], [6, 0, 12]].filter((_, k) => (k + turn) % 2 === 0)) {
					const about = `${name}, ${shared ? 'shared' : 'alone'}, stops ${stops}`;
					const made = parts();
					const root = group();
					all(root, made);
					const world = opticalWorld([root]);
					await world.install();
					const engine = new DiffuseEngine(options);
					let asked = 0;
					const ask = (more: object) => ({
						reflectance: world.reflectance(), sources: SOURCES, receivers: [], changes: [], ...more,
					});
					const sliced = { slice: 0, pause: () => new Promise<void>((resolve) => setImmediate(resolve)) };
					/** Casts blocks of one point at once, or some late, and is alone as the GPU is. */
					const help = (): PointHelp => {
						let patches: PointOccurrences = new Map();
						let out = 0;
						const helper = {
							alone: true,
							get room() { return 2 - out; },
							async cast(request: Parameters<PointHelper['cast']>[0]) {
								out++;
								const steps = pointBlockSteps(world.scene, patches, request, hemisphereOf(directionSet(request.stride)));
								let step = steps.next();
								while (!step.done) step = steps.next();
								await new Promise((resolve) => setTimeout(resolve, ++asked % 3));
								out--;
								return step.value;
							},
						} as unknown as PointHelper;
						return { fewest: 1, open: (occurrences) => void (patches = occurrences), helpers: () => [helper], end() {} };
					};
					const show = (more: object = {}) =>
						engine.update(world.scene, ask({ same: true, display, ...(shared ? { help: help() } : {}), ...more }));
					expect(await engine.update(world.scene, ask({ changes: world.take(), display }))).not.toBe('cancelled');
					const published = engine.displayRetained('fine')!.state.points;
					const before = new Map([...published].map(([key, rays]) => [key, { target: rays.target.slice(), distance: rays.distance.slice(), transmission: new Map(rays.transmission) }]));
					for (const edit of edits) {
						edit(root, made);
						await world.install();
						expect(await engine.update(world.scene, ask({ changes: world.take() }))).not.toBe('cancelled');
						for (const most of stops) {
							let looks = 0;
							const stopped = await show({ ...sliced, shouldStop: () => ++looks > most });
							kinds.add(stopped === 'cancelled' ? 'stopped' : 'done');
							const { state, set } = engine.displayRetained('fine')!;
							for (const rays of state.unfinished?.values() ?? []) {
								kinds.add('unfinished');
								for (const t of rays.target) expect(t, about).toBeLessThan(set.patches.length);
							}
						}
					}
					const rest = await show() as DiffuseResult;
					const { state, set } = engine.displayRetained('fine')!;
					const cold = new DiffuseEngine(options);
					const fresh = await cold.update(world.scene, ask({ display })) as DiffuseResult;
					const other = cold.displayRetained('fine')!;
					for (const [key, rays] of other.state.points) {
						const mine = state.points.get(key)!;
						const met = (t: number, from: typeof set) => (t < 0 ? t : from.patches[t]!.key);
						expect(Array.from(mine.target, (t) => met(t, set)), about).toEqual(Array.from(rays.target, (t) => met(t, other.set)));
						expect(mine.distance, about).toEqual(rays.distance);
						expect(mine.transmission, about).toEqual(rays.transmission);
					}
					expect(close(rest.display!.irradiance, fresh.display!.irradiance), about).toBeLessThan(2e-3);
					// What the first display kept is as it was.
					for (const [key, rays] of before) {
						const now = published.get(key)!;
						expect({ target: now.target, distance: now.distance, transmission: now.transmission }, about).toEqual(rays);
					}
					if (name === 'moved') expect(rest.display!.stats.rays, about).toBeLessThan(0.7 * fresh.display!.stats.rays);
				}
			}
		expect([...kinds]).toEqual(expect.arrayContaining(['stopped', 'unfinished']));
	}, 60_000);

	it('retains display rays exactly: repaint recasts nothing, an edit recasts only crossing rays, both equal a cold rebuild', async () => {
		const { root, wall, blocker } = scene();
		const world = opticalWorld([root]);
		await world.install();
		const options = { rays: 128, maxRays: 128 };
		const request = (level: DisplayRequest['level']): DisplayRequest => ({
			level, sites: SITES, charts: null, sky: SOURCES.sky,
		});
		const warm = new DiffuseEngine(options);
		const run = async (engine: DiffuseEngine, changes: ReturnType<typeof world.take>, level: DisplayRequest['level'], paint?: number) => {
			const result = await engine.update(world.scene, {
				reflectance: world.reflectance(
					paint === undefined ? undefined : (m) => (m === wall.material ? [paint, paint, paint] : undefined),
				),
				sources: SOURCES, receivers: [], changes, display: request(level),
			});
			if (result === 'cancelled') throw new Error('cancelled');
			return result;
		};
		const cold = await run(warm, world.take(), 'coarse');
		const coarseRays = cold.display!.stats.rays;
		expect(cold.display!.stats.recast).toBe(0);
		const fine = await run(warm, [], 'fine');
		expect(fine.display!.stats.rays).toBe(4 * coarseRays);

		const repaint = await run(warm, [], 'fine', 0.1);
		expect(repaint.display!.stats.rays).toBe(0);
		expect(repaint.display!.stats.retained).toBe(fine.display!.stats.rays);
		const repaintCold = await run(new DiffuseEngine(options), [], 'fine', 0.1);
		// Same rays and operator; warm and cold solves meet the same certificate.
		expect(close(repaint.display!.irradiance, repaintCold.display!.irradiance)).toBeLessThan(2e-3);
		expect(close(repaint.display!.irradiance, fine.display!.irradiance)).toBeGreaterThan(1e-2);

		blocker.position.x += 0.4;
		await world.install();
		const moved = await run(warm, world.take(), 'fine', 0.1);
		const { recast, retained } = moved.display!.stats;
		expect(recast).toBeGreaterThan(0);
		expect(recast).toBeLessThan(fine.display!.stats.rays / 2);
		expect(recast + retained).toBe(fine.display!.stats.rays);
		const movedCold = await run(new DiffuseEngine(options), [], 'fine', 0.1);
		// Solutions differ only by MC exchange sampling of rebuilt rows; display hits are exact.
		expect(moved.display!.stats.uncertain).toBe(movedCold.display!.stats.uncertain);
		expect(close(moved.display!.irradiance, movedCold.display!.irradiance)).toBeLessThan(2e-3);

		// Coarse retained since the first update accumulates the move too.
		const coarse = await run(warm, [], 'coarse', 0.1);
		expect(coarse.display!.stats.recast).toBeGreaterThan(0);
		const coarseCold = await run(new DiffuseEngine(options), [], 'coarse', 0.1);
		expect(coarse.display!.irradiance.length).toBe(coarseCold.display!.irradiance.length);
	});
});

describe('D1 worker host', () => {
	it('publishes, stops before an install mutates the scene, and folds pending bounds into the next solve', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.5));
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		const first = await world.install();
		const host = createDiffuseHost(world.scene);
		host.installed(world.take());
		const job = (): DiffuseJob => ({
			options: { rays: 64, maxRays: 64 },
			reflectance: [floor, wall].map((mesh) => {
				const { color } = mesh.material as { color: { r: number; g: number; b: number } };
				return [(mesh.material as { uuid: string }).uuid, { rho: [color.r, color.g, color.b] }];
			}),
			sources: { sky: null, lights: [{ kind: 'point', key: 'p', position: [0, 1, 0], intensity: [10, 10, 10] }], key: 'p' },
			receivers: [{ position: [0, 0, 0.5], normal: [0, 1, 0] }],
			gatherRays: 256,
		});
		expect((await host.run(1, first.epoch, job())).status).toBe('published');

		// An install arriving while a solve is paused stops it before the scene changes.
		wall.position.z = -1.5;
		const running = host.run(2, first.epoch, job());
		host.interrupt();
		const second = await world.install();
		host.installed(world.take());
		expect((await running).status).not.toBe('published');

		// A stale epoch is refused without work; the current one folds both deltas.
		expect((await host.run(3, first.epoch, job())).status).toBe('superseded');
		const recovered = await host.run(4, second.epoch, job());
		expect(recovered.status).toBe('published');
		if (recovered.status !== 'published') return;
		expect(recovered.result.work.exchange.recast).toBeGreaterThan(0);

		// Another solve of the same world takes the place of a plain one, and waits for a coupled one.
		const caustic = { isLive: () => ({ live: false, reason: 'none' }) } as unknown as DiffuseJob['caustic'];
		for (const [coupled, lights, ends] of [[false, 'p', 'cancelled'], [true, 'p', 'published'], [true, 'q', 'cancelled']] as const) {
			const before = host.run(5, second.epoch, { ...job(), sources: { ...job().sources, key: lights }, ...(coupled ? { caustic } : {}) });
			const after = host.run(6, second.epoch, job());
			expect((await before).status).toBe(ends);
			expect((await after).status).toBe('published');
		}

		// A display makes way for the caustic light of the same lamps and starts again after it.
		for (const dropped of [false, true]) {
			const shown = host.run(8, second.epoch, { ...job(), display: { level: 'fine', sites: [[0, 1, 0]], charts: null, sky: null, components: true } });
			const coupled = host.run(9, second.epoch, { ...job(), caustic });
			if (dropped) host.cancel(8);
			expect((await coupled).status).toBe('published');
			expect((await shown).status).toBe(dropped ? 'cancelled' : 'published');
		}
		const display = { level: 'fine', sites: [[0, 1, 0]], charts: null, sky: null, components: true } as const;
		const older = host.run(10, second.epoch, { ...job(), display: { ...display, sites: [[0, 1, 0]] } });
		const between = host.run(11, second.epoch, { ...job(), caustic });
		const newer = host.run(12, second.epoch, { ...job(), display: { ...display, sites: [[0, 1.5, 0]] } });
		expect((await Promise.all([older, between, newer])).map(({ status }) => status)).toEqual(['cancelled', 'published', 'published']);

		// Cancel by id.
		wall.position.z = -1.0;
		const third = await world.install();
		host.installed(world.take());
		const cancelled = host.run(7, third.epoch, job());
		host.cancel(7);
		expect((await cancelled).status).toBe('cancelled');
	});

	it('gathers another display of an unchanged world from new points alone, with the same light', async () => {
		const { root, wall } = scene();
		const world = opticalWorld([root]);
		const { epoch } = await world.install();
		const changes = world.take();
		const open = () => {
			const host = createDiffuseHost(world.scene);
			host.installed(changes);
			return host;
		};
		const reflectance: DiffuseJob['reflectance'] = [];
		root.traverse((object) => {
			const material = (object as Mesh).material as unknown as { uuid: string; color: { r: number; g: number; b: number } } | undefined;
			if (material) reflectance.push([material.uuid, { rho: [material.color.r, material.color.g, material.color.b] }]);
		});
		const job = (sites: Vec3[], change: Partial<DiffuseJob> = {}): DiffuseJob => ({
			options: { rays: 128, maxRays: 128 }, reflectance, sources: SOURCES, receivers: [], gatherRays: 0,
			display: { level: 'fine', sites, charts: null, sky: SOURCES.sky, components: true },
			...change,
		});
		let id = 0;
		const run = async (host: ReturnType<typeof open>, next: DiffuseJob) => {
			const outcome = await host.run(++id, epoch, next);
			if (outcome.status !== 'published') throw new Error(outcome.status);
			return outcome.result;
		};
		const bank = ({ display }: Awaited<ReturnType<typeof run>>) => ({
			irradiance: [...display!.irradiance], exponent: display!.exponent, components: display!.components,
		});
		const host = open();
		const first = await run(host, job(SITES));
		const { solution } = host.closure(epoch, SOURCES.key)!.closure;

		const again = await run(host, job(SITES));
		expect(host.closure(epoch, SOURCES.key)!.closure.solution).toBe(solution);
		expect(bank(again)).toEqual(bank(first));
		expect(again.display!.stats).toMatchObject({ rays: 0, recast: 0, uncertain: first.display!.stats.uncertain });
		expect({ quality: again.quality, labels: again.labels, solve: again.solve }).toEqual({
			quality: first.quality, labels: first.labels, solve: first.solve,
		});

		// So does a table that names a surface nobody sees, and the closure knows that name.
		const named: DiffuseJob['reflectance'] = [...reflectance, ['unseen', { rho: [0.5, 0.5, 0.5] }]];
		expect(bank(await run(host, job(SITES, { reflectance: named })))).toEqual(bank(first));
		expect(host.closure(epoch, SOURCES.key)!.closure.solution).toBe(solution);
		expect(JSON.parse(host.closure(epoch, SOURCES.key)!.reflectance)).toEqual(named);

		// Caustic light joins on a solve of its own; the ordinary one still stands.
		const ready = await run(host, job(SITES, { patches: true }));
		const identity = { snapshotKey: 's', partitionGeneration: 'p', coverageRevision: 'c', contactRevision: 'k', basisKey: 'b' };
		const before = await run(host, job(SITES));
		expect(ready.patches!.keys.length).toBeGreaterThan(0);
		const coupled = await run(host, job(SITES, {
			display: undefined,
			caustic: {
				status: 'qualified', identity, expected: identity, patchKeys: ready.patches!.keys,
				rhs: new Float64Array(3 * ready.patches!.keys.length).fill(5),
			},
		}));
		expect(coupled.caustic!.status).toBe('qualified');
		expect(bank(await run(host, job(SITES)))).toEqual(bank(before));

		// One more point: it alone is traced, and the bank is that of a host that saw it at once.
		const more = [...SITES, [0.217, 1.113, 0.519] as Vec3];
		const wider = await run(host, job(more));
		const once = await run(open(), job(more));
		expect(wider.display!.stats.rays).toBe(once.display!.stats.rays / more.length);
		expect(close(wider.display!.irradiance, once.display!.irradiance)).toBeLessThan(1e-3);

		// New light or paint takes a solve.
		const lit = await run(host, job(more, { sources: { ...SOURCES, lights: [], key: 'sky' } }));
		expect(bank(lit)).not.toEqual(bank(wider));
		const paint = (wall.material as unknown as { uuid: string }).uuid;
		const painted = await run(host, job(more, {
			reflectance: reflectance.map(([name, entry]) => [name, name === paint ? { rho: [0.1, 0.1, 0.1] } : entry]),
		}));
		expect(painted.display!.stats.retained).toBeGreaterThan(0);
		expect(bank(painted)).not.toEqual(bank(wider));
	});

	it('keeps retained state intact across transferred publications (cold → warm, repaint, source, geometry, refused install)', async () => {
		const floorMaterial = lambert(0.5);
		const floor = card([0, 0, 0], [0, 1, 0], 4, floorMaterial);
		const wall = card([0, 1, -2], [0, 0, 1], 4, lambert(0.8));
		const root = group(floor, wall);
		const world = opticalWorld([root]);
		const twin = opticalWorld([root]);
		const reference = new DiffuseEngine({ rays: 64, maxRays: 128 });
		const host = createDiffuseHost(world.scene);
		let lamp = 10;
		const job = (): DiffuseJob => ({
			options: { rays: 64, maxRays: 128 },
			reflectance: [floor, wall].map((mesh) => {
				const { color, uuid } = mesh.material as { color: { r: number; g: number; b: number }; uuid: string };
				return [uuid, { rho: [color.r, color.g, color.b] }];
			}),
			sources: { sky: null, lights: [{ kind: 'point', key: 'p', position: [0, 1, 0], intensity: [lamp, lamp, lamp] }], key: `p${lamp}` },
			receivers: [{ position: [0, 0, 0.5], normal: [0, 1, 0] }, { position: [0, 1.5, -2], normal: [0, 0, 1] }],
			gatherRays: 128, patches: true,
		});
		let epoch = (await world.install()).epoch;
		host.installed(world.take());
		await twin.install();
		/** Post through a real transfer list, as the worker does, then compare with the untransferred twin. */
		const step = async (id: number) => {
			const outcome: DiffuseOutcome = await host.run(id, epoch, job());
			expect(outcome.status).toBe('published');
			const posted = structuredClone(outcome, { transfer: resultTransfers(outcome, host.retained()) });
			if (outcome.status === 'published') expect(outcome.result.receivers.direct.byteLength).toBe(0); // really transferred
			const j = job();
			const main = (await reference.update(twin.scene, {
				reflectance: twin.reflectance(), sources: j.sources, receivers: j.receivers,
				changes: twin.take(), gatherRays: j.gatherRays,
			})) as DiffuseResult;
			if (posted.status !== 'published') throw new Error('not published');
			for (const key of ['direct', 'sky', 'bounceOne', 'remaining'] as const)
				expect([...posted.result.receivers[key]], key).toEqual([...main.receivers[key]]);
			expect([...posted.result.patches!.b]).toEqual([...main.patches.b]);
			return posted.result;
		};
		const cold = await step(1);
		expect(cold.work.operatorRebuilt).toBe(true);
		// Repaint: operator and every exchange ray retained, warm start from the transferred-away B.
		floorMaterial.color.setRGB(0.2, 0.2, 0.2);
		const repaint = await step(2);
		expect(repaint.work.exchange.rays).toBe(0);
		expect(repaint.work.operatorRebuilt).toBe(false);
		expect(repaint.quality).toBe('qualified');
		// Source change only.
		lamp = 25;
		const source = await step(3);
		expect(source.work.exchange.rays).toBe(0);
		// A refused install drops retention; the next accepted install recovers cold.
		host.reset();
		reference.reset();
		wall.position.z = -1.0;
		epoch = (await world.install()).epoch;
		host.installed(world.take());
		await twin.install();
		const recovered = await step(4);
		expect(recovered.work.operatorRebuilt).toBe(true);
		expect(recovered.work.exchange.recast).toBe(0);
	});
});

describe('D1 publication safety', () => {
	it('marks invalid sources and non-physical reflectance invalid, then recovers equal to a cold solve', async () => {
		const nonFiniteWorld = opticalWorld([group(sealedRoom([2, 1.5, 2.5], lambert(0.5)))]);
		await nonFiniteWorld.install();
		const nonFinite = await new DiffuseEngine({ rays: 32, maxRays: 32 }).update(nonFiniteWorld.scene, {
			reflectance: nonFiniteWorld.reflectance(), sources: point([0.65, 0.85, 1.05], Number.NaN),
			receivers: [{ position: [1, 0.75, 1.25], normal: [0, 1, 0] }], changes: nonFiniteWorld.take(),
		});
		if (nonFinite === 'cancelled') throw new Error('cancelled');
		expect(nonFinite.status).toBe('invalid');
		expect(nonFinite.quality).toBe('invalid');

		const overflowWorld = opticalWorld([group(sealedRoom([2, 1.5, 2.5], lambert(0.5)))]);
		await overflowWorld.install();
		const overflow = await new DiffuseEngine({ rays: 32, maxRays: 32 }).update(overflowWorld.scene, {
			reflectance: overflowWorld.reflectance(), sources: point([0.65, 0.85, 1.05], Number.POSITIVE_INFINITY),
			receivers: [], changes: overflowWorld.take(),
		});
		if (overflow === 'cancelled') throw new Error('cancelled');
		expect(overflow.quality).toBe('invalid');

		// Lossy (a black card) so ρ = 1.2 walls are unbounded rather than withheld.
		const world = opticalWorld([
			group(sealedRoom([2, 1.5, 2.5], lambert(0.5)), card([1, 0.75, 1.25], [0, 1, 0], 0.3, lambert(0))),
		]);
		await world.install();
		const options = { rays: 32, maxRays: 32, maxSweeps: 50 };
		const valid = point([0.65, 0.85, 1.05], 40);
		const table = world.reflectance();
		const supra = new Map(
			[...table].map(([id, entry]) => [
				id, entry.rho[0] === 0.5 ? { ...entry, rho: [1.2, 1.2, 1.2] as [number, number, number] } : entry,
			]),
		);
		const request = (sources: DiffuseSources, reflectance = table) => ({
			reflectance, sources,
			receivers: [{ position: [1, 0.75, 1.25] as [number, number, number], normal: [0, 1, 0] as [number, number, number] }],
			changes: world.take(),
		});
		const cold = await new DiffuseEngine(options).update(world.scene, request(valid));
		if (cold === 'cancelled') throw new Error('cancelled');
		expect(cold.quality).not.toBe('invalid');
		const poisons = [
			['non-finite source', request(point([0.65, 0.85, 1.05], Number.NaN))],
			['unbounded reflectance', request(valid, supra)],
		] as const;
		for (const [label, poison] of poisons) {
			const engine = new DiffuseEngine(options);
			const bad = await engine.update(world.scene, poison);
			if (bad === 'cancelled') throw new Error('cancelled');
			expect(bad.quality, label).toBe('invalid');
			expect(bad.work.retention, label).toBe('discarded-invalid');
			if (label === 'unbounded reflectance') {
				// Albedo is never altered to force a bound.
				const rho = Array.from(bad.patches.rho);
				expect(Math.max(...rho)).toBe(1.2);
				expect(rho.every((value) => value === 0 || value === 1.2)).toBe(true);
			}
			const next = await engine.update(world.scene, request(valid));
			if (next === 'cancelled') throw new Error('cancelled');
			expect(next.status).toBe(cold.status);
			expect(next.quality).toBe(cold.quality);
			expect(Array.from(next.patches.b)).toEqual(Array.from(cold.patches.b));
			expect(Array.from(next.receivers.bounceOne)).toEqual(Array.from(cold.receivers.bounceOne));
			expect(Array.from(next.receivers.remaining)).toEqual(Array.from(cold.receivers.remaining));
		}
	});
});

describe('D1 retention domain', () => {
	async function moveAt(offset: number, extra?: number) {
		const floor = card([offset, 0, 0], [0, 1, 0], 4, lambert(0.6));
		const wall = card([offset, 1.5, -1.5], [0, 0, 1], 3, lambert(0.8));
		const box = new Mesh(new BoxGeometry(0.5, 0.5, 0.5), lambert(0.7));
		box.position.set(offset + 0.6, 0.25, 0.4);
		const parts = [floor, wall, box];
		if (extra !== undefined) parts.push(card([extra, 0, 0], [0, 1, 0], 1, lambert(0.5)));
		const world = opticalWorld([group(...parts)]);
		const request = (changes: ReturnType<typeof world.take>) => ({
			reflectance: world.reflectance(),
			sources: { sky: uniformSky(10), lights: [], key: 'sky' },
			receivers: [{ position: [offset - 0.8, 0.001, 0.8] as [number, number, number], normal: [0, 1, 0] as [number, number, number] }],
			changes, gatherRays: 64,
		});
		await world.install();
		const engine = new DiffuseEngine({ patch: 1, rays: 32, maxRays: 32 });
		await engine.update(world.scene, request(world.take()));
		box.position.x += 0.3;
		await world.install();
		const incremental = (await engine.update(world.scene, request(world.take()))) as DiffuseResult;
		const full = (await new DiffuseEngine({ patch: 1, rays: 32, maxRays: 32 }).update(world.scene, request([]))) as DiffuseResult;
		return { incremental, full };
	}

	it('retains at 3 km, rebuilds outside the extent, and pads change boxes for Float32 rounding', async () => {
		const near = await moveAt(3000);
		expect(near.incremental.work.retention).toBe('retained');
		expect(near.incremental.work.exchange.retained).toBeGreaterThan(0);
		// Record-level equality: every retained and recast record is the full rebuild's.
		expect(near.incremental.operator.rawMass).toBe(near.full.operator.rawMass);
		expect(Array.from(near.incremental.patches.h0)).toEqual(Array.from(near.full.patches.h0));
		expect(Array.from(near.incremental.receivers.bounceOne)).toEqual(Array.from(near.full.receivers.bounceOne));
		expect(Array.from(near.incremental.receivers.sky)).toEqual(Array.from(near.full.receivers.sky));

		const far = await moveAt(0, RETENTION_EXTENT + 10);
		expect(far.incremental.work.retention).toBe('outside-domain');
		expect(far.incremental.work.exchange.retained).toBe(0);
		expect(far.incremental.operator.rawMass).toBe(far.full.operator.rawMass);

		// A record whose true origin lies inside a thin changed object 4.5 km out:
		// Float32 storage moves the origin 2.3e-4 m, past the fixed 1e-4 m padding.
		const x0 = 4500 + 2.3e-4;
		const stored = Float32Array.from([x0, 0.5, -1]);
		expect(Math.abs(stored[0]! - x0)).toBeGreaterThan(2e-4);
		const box = {
			min: [x0 - 1.1e-4, 0, 0] as [number, number, number],
			max: [x0 + 1.1e-4, 1, 1] as [number, number, number],
		};
		const along = Float32Array.from([0, 0, 1]);
		expect(segmentHits([box], stored, along, 0, 3)).toBe(false);
		const domain = retentionDomain([], [box])!;
		expect(domain.pad).toBeGreaterThan(2.3e-4);
		const padded = {
			min: box.min.map((v) => v - domain.pad) as [number, number, number],
			max: box.max.map((v) => v + domain.pad) as [number, number, number],
		};
		expect(segmentHits([padded], stored, along, 0, 3)).toBe(true);
	});
});

describe('D1 memory ledger and retained uncertainty', () => {
	it('counts coarse and fine display state, geometry, coexistence and transfer', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.6));
		const wall = card([0, 1.5, -1.5], [0, 0, 1], 3, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64 });
		const solve = async (level: DisplayLevel) =>
			(await engine.update(world.scene, {
				reflectance: world.reflectance(),
				sources: { sky: uniformSky(10), lights: [], key: 'sky' },
				receivers: [], changes: world.take(),
				display: { level, sites: [[0, 0.5, 0], [0, 1.5, 0]], charts: null, sky: uniformSky(10) },
			})) as DiffuseResult;

		const coarse = await solve('coarse');
		const a = coarse.work.memory!;
		expect(a.previous).toBe(0);
		expect(a.display.coarse).toBeGreaterThan(0);
		expect(a.display.fine).toBeUndefined();
		expect(a.operator).toBe(coarse.operator.bytes);
		expect(a.transfer).toBe(coarse.display!.irradiance.byteLength + (coarse.display!.surface?.values.byteLength ?? 0));
		expect(a.geometry).toBeGreaterThan(0);

		const fine = await solve('fine');
		const b = fine.work.memory!;
		// Both levels stay retained; the coarse level's rays are still held.
		expect(b.display.coarse).toBe(a.display.coarse);
		expect(b.display.fine).toBeGreaterThan(a.display.coarse!);
		// The previous epoch coexists only where the next does not share it: records,
		// geometry, operator and display rays are carried copy-on-write, so what is
		// alive twice is the replaced solution and the unwalked gather bytes.
		expect(b.previous).toBe(a.solution + a.receivers);
		expect(b.peak).toBe(b.previous + b.retained + b.scratch + b.transfer);
		// Unchanged geometry is shared by both sets and counted once.
		expect(b.geometry).toBe(a.geometry);
		const parts = b.operator + b.solution + b.exchange + b.shadows + b.receivers + b.geometry + b.display.coarse! + b.display.fine!;
		expect(b.retained).toBe(parts);
	});

	it('keeps uncertainty through a source-only edit and clears it on recovery', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.5));
		const ceiling = card([0, 2, 0], [0, -1, 0], 4, lambert(0.5));
		// A stand-in (provisional geometry) is unqualified: V1 answers every query uncertain.
		const standIn = new Mesh(new BoxGeometry(0.2, 0.2, 0.2), lambert(0.5));
		standIn.position.set(5, 0.1, 5);
		registerOpticalStandIn(standIn);
		const root = group(floor, ceiling, standIn);
		const world = opticalWorld([root], { allowUnqualified: true });
		const engine = new DiffuseEngine({ patch: 2, rays: 32, maxRays: 32 });
		const receivers = [{ position: [0, 0.001, 0] as [number, number, number], normal: [0, 1, 0] as [number, number, number] }];
		const step = async (sources: DiffuseSources) => {
			await world.install();
			const request = { reflectance: world.reflectance(), sources, receivers, gatherRays: 32 };
			const retained = (await engine.update(world.scene, { ...request, changes: world.take() })) as DiffuseResult;
			const cold = (await new DiffuseEngine({ patch: 2, rays: 32, maxRays: 32 }).update(world.scene, {
				...request, changes: [],
			})) as DiffuseResult;
			return { retained, cold };
		};
		const lamp = (i: number): DiffuseSources => ({
			sky: null, lights: [{ kind: 'point', key: 'lamp', position: [0, 1.5, 0], intensity: [i, i, i] }], key: `lamp:${i}`,
		});
		const first = await step(lamp(10));
		expect(first.retained.labels).toContain('uncertain-rays');
		expect(first.retained.quality).not.toBe('qualified');

		// Source-only: every certain record is retained; the uncertain ones are asked again and stay uncertain.
		const brighter = await step(lamp(20));
		expect(brighter.retained.work.retainedUncertain).toBeGreaterThan(0);
		expect(brighter.retained.labels).toEqual(brighter.cold.labels);
		expect(brighter.retained.quality).toBe(brighter.cold.quality);

		// Recovery: the stand-in leaves, every uncertain record is recast, the label clears.
		root.remove(standIn);
		const recovered = await step(lamp(20));
		expect(recovered.retained.work.retainedUncertain).toBe(0);
		expect(recovered.retained.labels).toEqual([]);
		expect(recovered.retained.quality).toBe('qualified');
		expect(recovered.retained.labels).toEqual(recovered.cold.labels);
		for (const key of ['direct', 'bounceOne'] as const)
			expect(Array.from(recovered.retained.receivers[key])).toEqual(Array.from(recovered.cold.receivers[key]));
	});
});

describe('D1 retained transport compaction', () => {
	const sun: DiffuseLight = {
		kind: 'distant',
		key: 'sun',
		direction: [0.4, 0.8, 0.3],
		irradiance: [5, 5, 5],
	};
	const lamp: DiffuseLight = {
		kind: 'point',
		key: 'lamp',
		position: [0.5, 2, 0.5],
		intensity: [20, 18, 15],
	};

	it('stores grey samples as scalars and promotes a row to RGB on its first tinted sample', () => {
		const row = emptyShadow(3, sun);
		setShadowValue(row, 0, 0.25, 0.25, 0.25);
		setShadowValue(row, 1, Number.NaN, Number.NaN, Number.NaN);
		expect(row.rgb).toBe(false);
		expect(row.value).toHaveLength(3);
		expect(row.end).toBeNull();
		setShadowValue(row, 2, 0.1, 0.2, 0.3);
		expect(row.rgb).toBe(true);
		expect(row.value).toHaveLength(9);
		for (let c = 0; c < 3; c++) {
			expect(shadowValue(row, 0, c)).toBe(0.25);
			expect(shadowValue(row, 1, c)).toBeNaN();
		}
		expect([0, 1, 2].map((c) => shadowValue(row, 2, c))).toEqual(
			[0.1, 0.2, 0.3].map(Math.fround),
		);
	});

	it('derives distant and point segment ends instead of storing them', () => {
		const row = emptyShadow(1, lamp);
		row.start.set([1, 2, 3]);
		expect(row.end).toBeNull();
		expect([0, 1, 2].map((i) => shadowEnd(row, lamp, 0, i))).toEqual([0.5, 2, 0.5]);
		const far = emptyShadow(1, sun);
		far.start.set([1, 2, 3]);
		const end = [0, 1, 2].map((i) => shadowEnd(far, sun, 0, i));
		const along = end.map((e, i) => (e - far.start[i]!) / sun.direction[i]!);
		expect(along[0]).toBeGreaterThan(1e3);
		expect(along[1]).toBeCloseTo(along[0]!, 6);
		expect(along[2]).toBeCloseTo(along[0]!, 6);
	});

	it('charges one start per patch, one scalar per sample and source, and shares an idle update', async () => {
		const floor = card([0, 0, 0], [0, 1, 0], 4, lambert(0.6));
		const wall = card([0, 1.5, -1.5], [0, 0, 1], 3, lambert(0.8));
		const world = opticalWorld([group(floor, wall)]);
		await world.install();
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 32 });
		const solve = async () =>
			(await engine.update(world.scene, {
				reflectance: world.reflectance(),
				sources: { sky: uniformSky(10), lights: [sun, lamp], key: 'sun+lamp' },
				receivers: [],
				changes: world.take(),
				display: { level: 'coarse', sites: [[0, 0.5, 0]], charts: null, sky: uniformSky(10) },
			})) as DiffuseResult;

		const first = await solve();
		const a = first.work.memory!;
		const patches = first.patches.keys.length;
		expect(patches).toBeGreaterThan(0);
		// start (3 × f32) once per patch; value (f32) and uncertain (u8) per source; no ends.
		expect(a.shadows).toBe(patches * 32 * (12 + 2 * (4 + 1)));

		const idle = await solve();
		const b = idle.work.memory!;
		expect(Array.from(idle.patches.h0)).toEqual(Array.from(first.patches.h0));
		expect(Array.from(idle.display!.irradiance)).toEqual(Array.from(first.display!.irradiance));
		expect(b.shadows).toBe(a.shadows);
		expect(b.exchange).toBe(a.exchange);
		// Records, geometry, operator and display rays are shared: only the replaced
		// solution, what the site gathered from it and the unwalked gather bytes are
		// alive twice.
		const gathered = 2 * 3 * 8 * NORMALS.length + POINT_OVERHEAD;
		expect(b.previous).toBe(a.solution + a.receivers + gathered);
	});
});
