/**
 * G1 settled direct on display receivers: the correction replaces only the raster
 * preview's open term, so the installed bank counts the source's flux once; it is
 * retained exactly (a repaint traces nothing, a moved blocker recasts only the
 * segments that cross it); and it is what the Stage's display bank carries.
 *
 * The independent reference is the G1 estimator on its own capture of the same
 * world (`estimateDirect`, 16 384 plain samples). The identity under test is
 * `preview + correction = settled`, where `preview` is the LTC Area's exact open
 * form factor. A profiled Point is not replaced: its raster color node carries
 * the Type C factor before the shadow map.
 */
import { describe, expect, it } from 'vitest';
import { DataUtils } from 'three';
import { integrateTable, type PhotometricTable } from '@portfolio/project-model/photometry';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import { DIRECT_STRIDE, previewIrradiance, settledDirect } from '$lib/render/diffuse/direct';
import type { DisplayProduct, DisplayRequest } from '$lib/render/diffuse/display';
import { packDirectBank } from '$lib/render/diffuse/display-pack';
import { resultTransfers, type DiffuseOutcome } from '$lib/render/diffuse/host';
import type { DiffuseLight, DiffuseSources, Rgb } from '$lib/render/diffuse/types';
import { estimateDirect, type DirectSource } from '$lib/render/emitters/estimator';
import { rectFromFrame, sampleEmitter } from '$lib/render/emitters/sampling';
import { fogDepth } from '$lib/render/weather/bounds';
import { visibility } from '$lib/render/weather/media';
import type { FogVolume } from '@portfolio/project-model/units';
import { tileOffset } from '$lib/render/skylight/atlas';
import { ATLAS_COLUMNS, IRRADIANCE_SIZE, paddedOctTile } from '$lib/render/skylight/sampling';
import { SURFACE_NORMALS, type SurfaceLayout } from '$lib/render/skylight/surface-layout';
import { card, group } from './world';
import { opticalWorld } from '../d1-qualification/world';

const NORMALS = paddedOctTile(IRRADIANCE_SIZE);
/** The tile normal nearest world up: LF's octahedral set has no exact axis. */
const UP = NORMALS.reduce((best, normal, i) => (normal[1]! > NORMALS[best]![1]! ? i : best), 0);
const UP_NORMAL = NORMALS[UP]!;
const STRIDE = IRRADIANCE_SIZE + 2;

const LUMINANCE = 1000 / (Math.PI * 1.44);
const PANEL: DiffuseLight = {
	kind: 'rect',
	key: 'panel',
	emitter: rectFromFrame([0, 2, 0], [1, 0, 0], [0, 0, -1], 1.2, 1.2),
	radiance: [LUMINANCE, LUMINANCE, LUMINANCE],
	shadow: true,
};

const TABLE: PhotometricTable = {
	format: 'lm63-type-c',
	vertical: [0, 30, 60, 90, 180],
	horizontal: [0, 90],
	candela: [
		[600, 520, 260, 40, 0],
		[600, 420, 160, 20, 0],
	],
	multiplier: 1,
	license: 'CC0 synthetic',
};

const PENDANT: DiffuseLight = {
	kind: 'point',
	key: 'pendant',
	position: [-1.5, 2, 0],
	intensity: [300, 300, 300],
	decay: 2,
	range: 0,
	shadow: false,
	profile: {
		table: TABLE,
		peak: 600,
		// A Point aimed down (local −Z → world −Y): world images of local +X, +Y, +Z.
		axes: [
			[1, 0, 0],
			[0, 0, -1],
			[0, 1, 0],
		],
		digest: 'test',
		integral: integrateTable(TABLE),
	},
};

type Paintable = { material: { color: { setRGB(r: number, g: number, b: number): void } } };

/** Black Lambert floor: the display bank then carries the correction alone. */
function blackFloor() {
	const floor = card([0, 0, 0], [0, 1, 0], [8, 8]);
	(floor as unknown as Paintable).material.color.setRGB(0, 0, 0);
	return floor;
}

/**
 * A black floor and a black horizontal slat: the display bank then carries the
 * settled direct correction alone (no reflected exitance, no sky), so the packed
 * value can be compared with the direct component exactly.
 */
function occludedWorld() {
	const slat = card([0.6, 1, 0], [0, 1, 0], [1.4, 1.4]);
	(slat as unknown as Paintable).material.color.setRGB(0, 0, 0);
	return { root: group(blackFloor(), slat), slat };
}

const SITES = [
	// open: no part of the panel is behind the slat
	[3.6, 0.02, 1.8] as const,
	// fully shadowed by the slat
	[0.8, 0.02, 0.2] as const,
	// penumbra: the slat's edge clips part of the emitter
	[2.3, 0.02, 0.2] as const,
];

function decode(display: DisplayProduct, site: number, texel: number): Rgb {
	const o = 4 * tileOffset(site, texel, STRIDE);
	const s = 2 ** -display.exponent;
	return [
		DataUtils.fromHalfFloat(display.irradiance[o]!) * s,
		DataUtils.fromHalfFloat(display.irradiance[o + 1]!) * s,
		DataUtils.fromHalfFloat(display.irradiance[o + 2]!) * s,
	];
}

/** The signed direct-response bank the Stage adds to direct diffuse. */
function decodeDirect(display: DisplayProduct, site: number, texel: number): Rgb {
	const bank = display.direct;
	if (bank === null) throw new Error('no direct-response bank was published');
	const o = 4 * tileOffset(site, texel, STRIDE);
	const s = 2 ** -bank.exponent;
	return [
		DataUtils.fromHalfFloat(bank.irradiance[o]!) * s,
		DataUtils.fromHalfFloat(bank.irradiance[o + 1]!) * s,
		DataUtils.fromHalfFloat(bank.irradiance[o + 2]!) * s,
	];
}

const directAt = (display: DisplayProduct, site: number) => {
	const at = (site * NORMALS.length + UP) * 3;
	return [0, 1, 2].map((c) => display.components!.direct[at + c]!);
};

const board = (sites: readonly (readonly number[])[], level: DisplayRequest['level']): DisplayRequest => ({
	level,
	sites: sites.map((site) => [...site] as [number, number, number]),
	charts: null,
	sky: null,
	components: true,
});

type World = Awaited<ReturnType<typeof opticalWorld>>;

async function solve(
	world: World,
	engine: DiffuseEngine,
	lights: readonly DiffuseLight[],
	sites: readonly (readonly number[])[] = SITES,
) {
	const result = await engine.update(world.scene, {
		reflectance: world.reflectance(),
		sources: {
			sky: null,
			lights,
			key: lights.map((light) => `${light.key}:${'shadow' in light ? light.shadow : 'p'}`).join('|'),
		},
		receivers: [],
		changes: world.take(),
		gatherRays: 0,
		display: board(sites, 'fine'),
	});
	if (result === 'cancelled') throw new Error('cancelled');
	return result.display!;
}

describe('G1 settled direct on display receivers', () => {
	it('replaces an Area preview only', () => {
		const plain: DiffuseLight = {
			kind: 'point',
			key: 'plain',
			position: [0, 2, 0],
			intensity: [100, 100, 100],
		};
		const distant: DiffuseLight = {
			kind: 'distant',
			key: 'sun',
			direction: [0, -1, 0],
			irradiance: [1, 1, 1],
		};
		const scope = settledDirect([PANEL, PENDANT, plain, distant]);
		expect(scope.sources.map((source) => [source.key, source.preview])).toEqual([
			['panel', 'area-ltc-open'],
		]);
		// A profiled Point's raster color node already carries the Type C factor
		// before its shadow map, so D1 has no preview to replace.
		expect(settledDirect([PENDANT]).sources).toEqual([]);
		// An authored `castShadow: false` is policy: the raster open term stands and
		// no correction may darken it.
		const artistic = settledDirect([{ ...PANEL, shadow: false }]);
		expect(artistic.sources).toEqual([]);
	});

	it('respects castShadow:false and returns to the settled term on/off/on', { timeout: 300_000 }, async () => {
		const { root } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 512, offset: 0, seed: 3 });
		const shadowed = await solve(world, engine, [PANEL]);
		expect(shadowed.stats.direct.sources).toBe(1);
		expect(shadowed.direct).not.toBeNull();
		expect(directAt(shadowed, 1)[0]!).toBeLessThan(-0.9 * previewIrradiance(settledDirect([PANEL]), SITES[1], UP_NORMAL)[0]);

		// Off: the panel is an artistic, unshadowed light. The bank carries no
		// correction and the preview is the whole term; nothing is darkened.
		const off = await solve(world, engine, [{ ...PANEL, shadow: false }]);
		expect(off.stats.direct.sources).toBe(0);
		expect(off.stats.direct.rays).toBe(0);
		expect(off.direct).toBeNull();
		expect(directAt(off, 1)).toEqual([0, 0, 0]);

		// On again: the term is recast and equals a cold solve exactly.
		const on = await solve(world, engine, [PANEL]);
		const cold = await solve(world, new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 512, offset: 0, seed: 3 }), [PANEL]);
		expect(on.stats.direct.sources).toBe(1);
		expect(directAt(on, 1)).toEqual(directAt(cold, 1));
		expect(directAt(on, 2)).toEqual(directAt(cold, 2));
	});

	it('invalidates retained samples when the emitter frame changes', { timeout: 300_000 }, async () => {
		const { root } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 64, offset: 0, seed: 9 });
		await solve(world, engine, [PANEL]);

		// Moved: every sample was drawn in the old frame, so all are recast.
		const moved: DiffuseLight = {
			...PANEL,
			emitter: rectFromFrame([0.4, 2, 0], [1, 0, 0], [0, 0, -1], 1.2, 1.2),
		};
		const warm = await solve(world, engine, [moved]);
		expect(warm.stats.direct.recast).toBe(SITES.length * 64);
		expect(warm.stats.direct.retained).toBe(0);
		const cold = await solve(
			world,
			new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 64, offset: 0, seed: 9 }),
			[moved],
		);
		expect(directAt(warm, 1)).toEqual(directAt(cold, 1));
		expect(directAt(warm, 2)).toEqual(directAt(cold, 2));

		// Rotated in its own plane: the same area and normal, a different frame.
		const turned: DiffuseLight = {
			...moved,
			emitter: rectFromFrame([0.4, 2, 0], [0, 0, 1], [1, 0, 0], 1.2, 1.2),
		};
		const rotated = await solve(world, engine, [turned]);
		expect(rotated.stats.direct.recast).toBe(SITES.length * 64);

		// Resized: the frame keeps its centre and winding but spans new edges.
		const resized: DiffuseLight = {
			...turned,
			emitter: rectFromFrame([0.4, 2, 0], [0, 0, 1], [1, 0, 0], 1.8, 1.2),
		};
		const wide = await solve(world, engine, [resized]);
		expect(wide.stats.direct.recast).toBe(SITES.length * 64);
	});

	it('keeps retained samples for radiometric edits', { timeout: 300_000 }, async () => {
		const { root } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 64, offset: 0, seed: 21 });
		const first = await solve(world, engine, [PANEL]);
		const brighter: DiffuseLight = {
			...PANEL,
			radiance: [PANEL.radiance[0] * 2, PANEL.radiance[1] * 2, PANEL.radiance[2] * 2],
		};
		const warm = await solve(world, engine, [brighter]);
		expect(warm.stats.direct.recast).toBe(0);
		expect(warm.stats.direct.retained).toBe(SITES.length * 64);
		expect(directAt(warm, 2)[0]!).toBeCloseTo(2 * directAt(first, 2)[0]!, 5);
	});

	it('adds nothing on an open receiver and the occlusion exactly under a blocker', { timeout: 300_000 }, async () => {
		const { root } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const sources: DiffuseSources = { sky: null, lights: [PANEL], key: 'panel' };
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 512, offset: 0, seed: 7 });
		const result = await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources,
			receivers: [],
			changes: world.take(),
			gatherRays: 0,
			display: board(SITES, 'fine'),
		});
		if (result === 'cancelled') throw new Error('cancelled');
		const display = result.display!;
		expect(display.stats.direct.sources).toBe(1);
		expect(display.stats.direct.rays).toBe(SITES.length * 512);
		expect(display.direct).not.toBeNull();

		// The open site's preview is the exact settled result: every sample is
		// unoccluded, so the correction is bitwise zero and nothing double counts.
		expect(directAt(display, 0)).toEqual([0, 0, 0]);

		// The estimator runs on its own capture of the same geometry.
		const independent = occludedWorld();
		const reference = opticalWorld([independent.root]);
		await reference.install();
		const source: DirectSource = {
			kind: 'rect',
			id: 'panel',
			emitter: PANEL.emitter,
			radiance: PANEL.radiance,
		};
		const rows: { site: number; open: number; direct: number; installed: number; reference: number; sigma: number }[] = [];
		SITES.forEach((site, i) => {
			if (i === 0) return;
			const receiver = {
				position: [...site] as [number, number, number],
				normal: UP_NORMAL,
				positionError: 0,
			};
			const plain = estimateDirect(reference.scene, source, receiver, {
				samples: 16_384,
				seed: 5,
				branch: 'plain',
			});
			const open = previewIrradiance(settledDirect([PANEL]), site, UP_NORMAL)[0];
			const installed = open + directAt(display, i)[0]!;
			// 512 display samples against 16 384 reference samples: the difference has
			// sigma sqrt(16384/512 + 1) times the reference's own standard error.
			const sigma = plain.standardError * Math.sqrt(16_384 / 512 + 1) + 1e-9;
			// 1 % of the open term: the band a 512-sample finite-source estimate
			// carries at a penumbra edge, where the reference's own variance is not
			// a bound on the difference between two independent sample sets.
			expect(Math.abs(installed - plain.irradiance[0])).toBeLessThan(4 * sigma + 0.01 * open);
			expect(directAt(display, i)[0]).toBeLessThan(0);
			rows.push({ site: i, open, direct: directAt(display, i)[0]!, installed, reference: plain.irradiance[0], sigma });
		});
		// The fully shadowed site loses at least a tenth of its open light.
		const shadowedOpen = previewIrradiance(settledDirect([PANEL]), SITES[1], UP_NORMAL)[0];
		expect(directAt(display, 1)[0]).toBeLessThan(-0.1 * shadowedOpen);

		// The packed direct-response bank the Stage reads carries the same value
		// (half-float precision); the environment bank carries none of it.
		const packed = decodeDirect(display, 1, UP);
		const component = directAt(display, 1)[0]!;
		expect(Math.abs(packed[0]! - component)).toBeLessThan(2e-3 * Math.abs(component));
		expect(decode(display, 1, UP)).toEqual([0, 0, 0]);
		if (process.env.G1_EVIDENCE) {
			const { mkdirSync, writeFileSync } = await import('node:fs');
			mkdirSync('tests/e2e/g1-qualification/evidence', { recursive: true });
			writeFileSync(
				'tests/e2e/g1-qualification/evidence/direct-install.json',
				`${JSON.stringify(
					{ rows, packed: packed[0], component, displayBank: decode(display, 1, UP)[0] },
					null,
					2,
				)}\n`,
			);
		}
	});

	it('replaces the unattenuated Area preview with the fogged settled term', { timeout: 300_000 }, async () => {
		const { root } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const fog: FogVolume[] = [
			{
				id: 'fog',
				center: [0, 1, 0],
				halfSize: [3, 1.1, 3],
				density: 0.3,
				albedo: [0, 0, 0],
				g: 0,
				yaw: 0,
			},
		];
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 32, offset: 0, seed: 12 });
		const result = await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: { sky: null, fog, lights: [PANEL], key: 'fogged-panel' },
			receivers: [],
			changes: world.take(),
			gatherRays: 0,
			display: board(SITES, 'fine'),
		});
		if (result === 'cancelled') throw new Error('cancelled');
		const display = result.display!;
		// A shadow-off Area is in scope only because fog must replace its preview.
		expect(settledDirect([{ ...PANEL, shadow: false }], fog).sources).toHaveLength(1);
		expect(settledDirect([{ ...PANEL, shadow: false }]).sources).toHaveLength(0);
		// The open site carries a nonzero correction: it cancels the unattenuated
		// preview and adds the medium-attenuated settled term.
		expect(directAt(display, 0)[0]).not.toBe(0);

		const independent = occludedWorld();
		const reference = opticalWorld([independent.root]);
		await reference.install();
		const samples = 4096;
		const rows: { site: number; installed: number; expected: number; relative: number }[] = [];
		for (const [i, site] of SITES.entries()) {
			let sum = 0;
			for (let k = 0; k < samples; k++) {
				const sample = sampleEmitter(PANEL.emitter, site, (k % 64 + 0.5) / 64, (Math.floor(k / 64) + 0.5) / 64);
				if (sample === null) continue;
				const cos = UP_NORMAL[0] * sample.direction[0] + UP_NORMAL[1] * sample.direction[1] + UP_NORMAL[2] * sample.direction[2];
				if (!(cos > 0)) continue;
				const medium = Math.exp(-fogDepth(fog, site, sample.direction, sample.distance));
				const t = visibility(reference.scene, site, sample.direction, sample.point);
				const g = (cos * sample.cosLight) / (sample.distance * sample.distance * sample.pdfArea);
				sum += g * medium * t[0]! / samples;
			}
			const installed = previewIrradiance(settledDirect([PANEL], fog), site, UP_NORMAL)[0]! + directAt(display, i)[0]!;
			const expected = PANEL.radiance[0]! * sum;

			const error = Math.abs(installed - expected) / Math.max(expected, 1);
			expect(error).toBeLessThan(0.025);
			rows.push({ site: i, installed, expected, relative: error });
		}
		if (process.env.G1_EVIDENCE) {
			const { mkdirSync, writeFileSync } = await import('node:fs');
			mkdirSync('tests/e2e/g1-qualification/evidence', { recursive: true });
			writeFileSync(
				'tests/e2e/g1-qualification/evidence/direct-fog-production.json',
				`${JSON.stringify({ samples: 32, reference: samples, rows }, null, 2)}\n`,
			);
		}

		// A warm authored-shadow toggle in fog must recast the retained rows: the
		// V1 policy that produced T is part of the row identity, not only geometry.
		const fogged = async (shadow: boolean, warm: boolean) => {
			const lights = [{ ...PANEL, shadow }];
			const result = await (warm
				? engine
				: new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 32, offset: 0, seed: 12 })
			).update(world.scene, {
				reflectance: world.reflectance(),
				sources: { sky: null, fog, lights, key: `fogged-toggle:${shadow}` },
				receivers: [],
				changes: world.take(),
				gatherRays: 0,
				display: board(SITES, 'fine'),
			});
			if (result === 'cancelled') throw new Error('cancelled');
			return result.display!;
		};
		const off = await fogged(false, true);
		const open = await fogged(false, false);
		expect(directAt(off, 1)).toEqual(directAt(open, 1));
		const on = await fogged(true, true);
		const shadowedCold = await fogged(true, false);
		expect(directAt(on, 1)).toEqual(directAt(shadowedCold, 1));
		expect(directAt(on, 1)).not.toEqual(directAt(off, 1));
	});

	it('keeps an unaffected receiver at exactly zero correction in fog', { timeout: 300_000 }, async () => {
		// The panel and the whole receiver-to-panel segment are outside both fog
		// volumes, so every sample is unaffected (T = 1). The pilot must choose
		// control, whose g (T - 1) terms are exactly zero: the preview stands
		// untouched, and no sampling noise reaches a lit receiver.
		const floor = card([0, 0, 0], [0, 1, 0], [12, 12]);
		(floor as unknown as Paintable).material.color.setRGB(0, 0, 0);
		const world = opticalWorld([group(floor)]);
		await world.install();
		const fog: FogVolume[] = [
			{
				id: 'fog',
				center: [0, 1, 0],
				halfSize: [3, 1.1, 3],
				density: 0.3,
				albedo: [0, 0, 0],
				g: 0,
				yaw: 0,
			},
		];
		const clear: DiffuseLight = {
			...PANEL,
			key: 'panel-clear',
			emitter: rectFromFrame([5.2, 2, 5.2], [1, 0, 0], [0, 0, -1], 1.2, 1.2),
		};
		const site = [5.2, 0.02, 5.2] as const;
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 32, offset: 0, seed: 12 });
		const result = await engine.update(world.scene, {
			reflectance: world.reflectance(),
			sources: { sky: null, fog, lights: [clear], key: 'clear-fog' },
			receivers: [],
			changes: world.take(),
			gatherRays: 0,
			display: board([site], 'fine'),
		});
		if (result === 'cancelled') throw new Error('cancelled');
		const display = result.display!;
		expect(settledDirect([clear], fog).volumetric).toBe(true);
		expect(directAt(display, 0)).toEqual([0, 0, 0]);
		// The pilot chose control from 32 independent samples; the measured row is
		// still production's 32 samples and its retained bytes are unchanged.
		expect(display.stats.direct.branches).toEqual({ plain: 0, control: 1 });
		expect(display.stats.direct.pilot).toBe(32);
		expect(display.stats.direct.bytes).toBe(32 * DIRECT_STRIDE * 4 + 32);
		const preview = previewIrradiance(settledDirect([clear], fog), site, UP_NORMAL)[0]!;
		expect(preview).toBeGreaterThan(0);
	});

	it('restores exact zero after a warm clear-path blocker removal in fog', { timeout: 300_000 }, async () => {
		// The receiver's row is built while a slat covers the whole panel, so the
		// pilot chooses plain. Moving the slat away recasts the crossed segments
		// and refreshes the pilot, which now sees the open endpoint and chooses
		// control: exactly zero, not plain's open-quadrature noise.
		const floor = card([0, 0, 0], [0, 1, 0], [12, 12]);
		(floor as unknown as Paintable).material.color.setRGB(0, 0, 0);
		const slat = card([5.2, 1, 5.2], [0, 1, 0], [1.4, 1.4]);
		(slat as unknown as Paintable).material.color.setRGB(0, 0, 0);
		const world = opticalWorld([group(floor, slat)]);
		await world.install();
		const fog: FogVolume[] = [
			{
				id: 'fog',
				center: [0, 1, 0],
				halfSize: [3, 1.1, 3],
				density: 0.3,
				albedo: [0, 0, 0],
				g: 0,
				yaw: 0,
			},
		];
		const clear: DiffuseLight = {
			...PANEL,
			key: 'panel-clear',
			emitter: rectFromFrame([5.2, 2, 5.2], [1, 0, 0], [0, 0, -1], 1.2, 1.2),
		};
		const site = [5.2, 0.02, 5.2] as const;
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 32, offset: 0, seed: 12 });
		const run = async () => {
			const result = await engine.update(world.scene, {
				reflectance: world.reflectance(),
				sources: { sky: null, fog, lights: [clear], key: 'clear-warm' },
				receivers: [],
				changes: world.take(),
				gatherRays: 0,
				display: board([site], 'fine'),
			});
			if (result === 'cancelled') throw new Error('cancelled');
			return result.display!;
		};
		const blocked = await run();
		expect(blocked.stats.direct.branches).toEqual({ plain: 1, control: 0 });
		const preview = previewIrradiance(settledDirect([clear], fog), site, UP_NORMAL)[0]!;
		expect(Math.abs(preview + directAt(blocked, 0)[0]!)).toBeLessThan(1e-3);
		slat.position.set(5.2, 3, 5.2);
		await world.install();
		const open = await run();
		expect(open.stats.direct.recast).toBeGreaterThan(0);
		expect(open.stats.direct.repilots).toBe(1);
		expect(open.stats.direct.pilot).toBe(32);
		expect(directAt(open, 0)).toEqual([0, 0, 0]);
	});

	it('refreshes the pilot for a partial blocker move and matches a cold solve', { timeout: 300_000 }, async () => {
		// A partial move crosses only some retained segments. The warm solve must
		// recast those, re-run the independent pilot for the affected row and
		// otherwise keep its samples, so its result equals a cold solve exactly.
		const { root, slat } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const fog: FogVolume[] = [
			{
				id: 'fog',
				center: [0, 1, 0],
				halfSize: [3, 1.1, 3],
				density: 0.3,
				albedo: [0, 0, 0],
				g: 0,
				yaw: 0,
			},
		];
		const sources: DiffuseSources = { sky: null, fog, lights: [PANEL], key: 'fog-partial' };
		const options = { rays: 64, maxRays: 64, shadowRays: 32, offset: 0, seed: 12 };
		const run = async (engine: DiffuseEngine, changes: ReturnType<typeof world.take>) => {
			const result = await engine.update(world.scene, {
				reflectance: world.reflectance(),
				sources,
				receivers: [],
				changes,
				gatherRays: 0,
				display: board(SITES, 'fine'),
			});
			if (result === 'cancelled') throw new Error('cancelled');
			return result.display!;
		};
		const warm = new DiffuseEngine(options);
		const first = await run(warm, world.take());
		expect(first.stats.direct.pilot).toBe(SITES.length * 32);
		slat.position.x += 0.4;
		await world.install();
		const moved = await run(warm, world.take());
		expect(moved.stats.direct.recast).toBeGreaterThan(0);
		expect(moved.stats.direct.repilots).toBe(SITES.length);
		const cold = await run(new DiffuseEngine(options), []);
		expect(Array.from(moved.components!.direct)).toEqual(Array.from(cold.components!.direct));
	});

	it('refreshes the pilot on a blocker edit that crosses no measured sample', { timeout: 300_000 }, async () => {
		// Adding a far blocker edits the blocker set but crosses no measured or
		// pilot sample. The row's pilot is not retained, so every shadowed row
		// must be re-piloted; otherwise a warm solve could keep a branch a cold
		// solve would not choose.
		const { root } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const fog: FogVolume[] = [
			{
				id: 'fog',
				center: [0, 1, 0],
				halfSize: [3, 1.1, 3],
				density: 0.3,
				albedo: [0, 0, 0],
				g: 0,
				yaw: 0,
			},
		];
		const sources: DiffuseSources = { sky: null, fog, lights: [PANEL], key: 'fog-pilot-only' };
		const options = { rays: 64, maxRays: 64, shadowRays: 32, offset: 0, seed: 12 };
		const run = async (engine: DiffuseEngine, changes: ReturnType<typeof world.take>) => {
			const result = await engine.update(world.scene, {
				reflectance: world.reflectance(),
				sources,
				receivers: [],
				changes,
				gatherRays: 0,
				display: board(SITES, 'fine'),
			});
			if (result === 'cancelled') throw new Error('cancelled');
			return result.display!;
		};
		const warm = new DiffuseEngine(options);
		const first = await run(warm, world.take());
		expect(first.stats.direct.pilot).toBe(SITES.length * 32);
		const far = card([-3, 1, -3], [0, 1, 0], [0.4, 0.4]);
		(far as unknown as Paintable).material.color.setRGB(0, 0, 0);
		root.add(far);
		await world.install();
		const moved = await run(warm, world.take());
		expect(moved.stats.direct.recast).toBe(0);
		expect(moved.stats.direct.repilots).toBe(SITES.length);
		expect(moved.stats.direct.pilot).toBe(SITES.length * 32);
		const cold = await run(new DiffuseEngine(options), []);
		expect(Array.from(moved.components!.direct)).toEqual(Array.from(cold.components!.direct));
	});

	it('transfers the signed direct bank to the display host', () => {
		const direct = new Uint16Array(4);
		const surface = new Uint16Array(4);
		const display = {
			irradiance: new Uint16Array(4),
			exponent: 0,
			surface: null,
			direct: { irradiance: direct, exponent: 0, surface: { values: surface, decode: 1 } },
		} as unknown as DisplayProduct;
		const outcome = {
			status: 'published',
			epoch: 0,
			result: {
				display,
				receivers: {
					direct: new Float32Array(1),
					sky: new Float32Array(1),
					bounceOne: new Float32Array(1),
					remaining: new Float32Array(1),
					uncertain: new Uint8Array(1),
				},
				patches: null,
			},
		} as unknown as DiffuseOutcome;
		const transfers = resultTransfers(outcome);
		expect(transfers).toContain(direct.buffer);
		expect(transfers).toContain(surface.buffer);
	});

	it('packs a chart correction with the corrector\u2019s own scale', () => {
		const values = new Float64Array(3 * SURFACE_NORMALS);
		values[0] = 2;
		values[1] = -1;
		values[2] = 0.5;
		// Only the fields `packDirectBank` reads are needed to witness the branch.
		const layout = {
			samples: 1,
			charts: [{ cuts: {}, offset: 0, width: 1, height: 1 }],
		} as unknown as SurfaceLayout;
		const packed = packDirectBank(true, [], [values], 1, layout)!;
		expect(packed.irradiance.length).toBe(4 * ATLAS_COLUMNS * (IRRADIANCE_SIZE + 2) ** 2);
		expect(packed.surface).not.toBeNull();
		const surface = packed.surface!;
		const decoded = DataUtils.fromHalfFloat(surface.values[0]!) * surface.decode;
		expect(decoded).toBeCloseTo(2, 2);
	});

	it('follows the authored shadow switch for a Point in D1', { timeout: 300_000 }, async () => {
		const { root } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const lamp: DiffuseLight = {
			kind: 'point',
			key: 'lamp',
			position: [0.6, 2, 0],
			intensity: [100, 100, 100],
			decay: 2,
			range: 0,
			shadow: true,
		};
		// Receiver 0 is directly under the slat; receiver 1 is open beside it.
		const receivers = [
			{ position: [0.6, 0.02, 0.2] as [number, number, number], normal: [0, 1, 0] as [number, number, number] },
			{ position: [2.3, 0.02, 0.2] as [number, number, number], normal: [0, 1, 0] as [number, number, number] },
		];
		const engine = () => new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 128, offset: 0, seed: 4 });
		const run = async (lights: DiffuseLight[], solve = engine()) => {
			const result = await solve.update(world.scene, {
				reflectance: world.reflectance(),
				sources: { sky: null, lights, key: lights.map((light) => `${light.key}:${'shadow' in light ? light.shadow : '-'}`).join('|') },
				receivers,
				changes: world.take(),
				gatherRays: 0,
			});
			if (result === 'cancelled') throw new Error('cancelled');
			return result.receivers.direct;
		};
		const shadowed = await run([lamp]);
		expect(shadowed[0]!).toBeLessThan(0.01 * shadowed[3]!);
		const open = await run([{ ...lamp, shadow: false }]);
		expect(open[0]!).toBeGreaterThan(1.5 * open[3]!);
		// Off then on with a warm engine equals a cold solve: the switch is part of
		// the shadow row's identity, not a stale retained visibility.
		const warm = engine();
		await run([lamp], warm);
		await run([{ ...lamp, shadow: false }], warm);
		const on = await run([lamp], warm);
		const cold = await run([lamp]);
		expect(Array.from(on)).toEqual(Array.from(cold));
	});

	it('reports the completed-system cost beside the raster-only fill', { timeout: 300_000 }, async () => {
		const { root } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const run = async (lights: DiffuseLight[]) => {
			const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 32, offset: 0, seed: 13 });
			const result = await engine.update(world.scene, {
				reflectance: world.reflectance(),
				sources: { sky: null, lights, key: lights.length ? 'panel' : 'none' },
				receivers: [],
				changes: world.take(),
				gatherRays: 0,
				display: board(SITES, 'fine'),
			});
			if (result === 'cancelled') throw new Error('cancelled');
			return result.display!;
		};
		const installed = await run([PANEL]);
		const rasterOnly = await run([]);
		expect(installed.stats.direct.rays).toBe(SITES.length * 32);
		expect(rasterOnly.stats.direct.rays).toBe(0);
		expect(installed.stats.direct.sources).toBe(1);
		expect(installed.stats.bytes).toBeGreaterThan(rasterOnly.stats.bytes);
		expect(installed.direct).not.toBeNull();
		expect(rasterOnly.direct).toBeNull();
		const report = {
			level: 'fine',
			sites: SITES.length,
			direct: {
				sources: installed.stats.direct.sources,
				raysPerSite: 32,
				bytes: installed.stats.direct.points * DIRECT_STRIDE * 4,
			},
			withCorrection: { rays: installed.stats.rays, bytes: installed.stats.bytes },
			rasterOnly: { rays: rasterOnly.stats.rays, bytes: rasterOnly.stats.bytes },
		};
		if (process.env.G1_EVIDENCE) {
			const { mkdirSync, writeFileSync } = await import('node:fs');
			mkdirSync('tests/e2e/g1-qualification/evidence', { recursive: true });
			writeFileSync(
				'tests/e2e/g1-qualification/evidence/direct-install-cost.json',
				`${JSON.stringify(report, null, 2)}\n`,
			);
		}
	});

	it('retains direct samples: a repaint traces none, a moved blocker recasts only crossings', { timeout: 300_000 }, async () => {
		const { root, slat } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const sources: DiffuseSources = { sky: null, lights: [PANEL], key: 'panel' };
		const options = { rays: 64, maxRays: 64, shadowRays: 128, offset: 0, seed: 3 };
		const run = async (engine: DiffuseEngine, changes: ReturnType<typeof world.take>) => {
			const result = await engine.update(world.scene, {
				reflectance: world.reflectance(),
				sources,
				receivers: [],
				changes,
				gatherRays: 0,
				display: board(SITES, 'fine'),
			});
			if (result === 'cancelled') throw new Error('cancelled');
			return result;
		};
		const warm = new DiffuseEngine(options);
		const cold = await run(warm, world.take());
		const samples = cold.display!.stats.direct.rays;
		expect(samples).toBe(SITES.length * options.shadowRays);
		expect(cold.display!.stats.direct.recast).toBe(0);

		const repaint = await run(warm, []);
		expect(repaint.display!.stats.direct.rays).toBe(0);
		expect(repaint.display!.stats.direct.recast).toBe(0);
		expect(repaint.display!.stats.direct.retained).toBe(samples);
		expect(Array.from(repaint.display!.components!.direct)).toEqual(
			Array.from(cold.display!.components!.direct),
		);

		slat.position.x += 0.4;
		await world.install();
		const moved = await run(warm, world.take());
		expect(moved.display!.stats.direct.rays).toBeGreaterThan(0);
		expect(moved.display!.stats.direct.rays).toBeLessThan(0.8 * samples);
		const movedCold = await run(new DiffuseEngine(options), []);
		const diff = Array.from(moved.display!.components!.direct).map((value, i) =>
			Math.abs(value - movedCold.display!.components!.direct[i]!),
		);
		expect(Math.max(...diff)).toBeLessThan(1e-9);
		// The installed value changed with the blocker.
		expect(Array.from(moved.display!.components!.direct)).not.toEqual(
			Array.from(cold.display!.components!.direct),
		);
	});
});
