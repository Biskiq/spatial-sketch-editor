/**
 * G1 settled direct light: the raster Area preview replaces its open term with
 * a retained, occluded correction, and the independent estimator agrees with
 * analytic quadrature. Retained samples follow only non-radiometric edits;
 * emitter frame, blocker crossings, shadow policy and fog identity invalidate
 * exactly what they must. The production scene-light path feeds the same D1
 * solve and catches a proxy Point duplicating an Area's flux.
 */
import { describe, expect, it } from 'vitest';
import {
	BoxGeometry,
	DataUtils,
	DoubleSide,
	FrontSide,
	Group,
	Mesh,
	MeshLambertMaterial,
	PlaneGeometry,
	Vector3,
	type Object3D,
	type Side,
} from 'three';
import {
	photometricAngles,
	integrateTable,
	tableIntensity,
	tablePeak,
	type PhotometricTable,
} from '@portfolio/project-model/photometry';
import type { FogVolume } from '@portfolio/project-model/units';
import { previewIrradiance, settledDirect } from '$lib/render/diffuse/direct';
import type { DisplayProduct, DisplayRequest } from '$lib/render/diffuse/display';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import type { DiffuseLight, DiffuseSources, Rgb } from '$lib/render/diffuse/types';
import { estimateDirect, traceSample, type DirectEstimate, type DirectSource } from '$lib/render/emitters/estimator';
import {
	rectFromFrame,
	sampleEmitter,
	type RectEmitter,
	type Vec3,
} from '$lib/render/emitters/sampling';
import { tileOffset } from '$lib/render/skylight/atlas';
import { IRRADIANCE_SIZE, paddedOctTile } from '$lib/render/skylight/sampling';
import { fogDepth } from '$lib/render/weather/bounds';
import { visibility } from '$lib/render/weather/media';
import { opticalWorld } from '../diffuse/world';

const UP: Vec3 = [0, 1, 0];
const HEIGHT = 2;
const NORMALS = paddedOctTile(IRRADIANCE_SIZE);
/** The tile normal nearest world up: the octahedral set has no exact axis. */
const UP_TILE = NORMALS.reduce((best, normal, i) => (normal[1]! > NORMALS[best]![1]! ? i : best), 0);
const UP_NORMAL = NORMALS[UP_TILE]!;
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
	candela: [[600, 520, 260, 40, 0], [600, 420, 160, 20, 0]],
	multiplier: 1,
	license: 'CC0 synthetic',
};

const PENDANT: DiffuseLight = {
	kind: 'point', key: 'pendant', position: [-1.5, 2, 0], intensity: [300, 300, 300],
	decay: 2, range: 0, shadow: false,
	profile: { table: TABLE, peak: 600, axes: [[1, 0, 0], [0, 0, -1], [0, 1, 0]], digest: 'test', integral: integrateTable(TABLE) },
};

const FOG: FogVolume[] = [{ id: 'fog', center: [0, 1, 0], halfSize: [3, 1.1, 3], density: 0.3, albedo: [0, 0, 0], g: 0, yaw: 0 }];

function card(center: Vec3, normal: Vec3, size: number | [number, number], side: Side = DoubleSide) {
	const [w, h] = typeof size === 'number' ? [size, size] : size;
	const mesh = new Mesh(new PlaneGeometry(w, h), new MeshLambertMaterial({ side }));
	mesh.position.set(...center);
	mesh.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), new Vector3(...normal).normalize());
	return mesh;
}

function restingBox(x: number, z: number, size: Vec3) {
	const mesh = new Mesh(new BoxGeometry(...size), new MeshLambertMaterial({ side: FrontSide }));
	mesh.position.set(x, size[1] / 2, z);
	return mesh;
}

function group(...children: Object3D[]) {
	const root = new Group();
	children.forEach((child) => root.add(child));
	return root;
}

function occludedWorld() {
	const black = (mesh: Mesh) => {
		(mesh.material as unknown as { color: { setRGB(r: number, g: number, b: number): void } }).color.setRGB(0, 0, 0);
		return mesh;
	};
	const slat = black(card([0.6, 1, 0], UP, [1.4, 1.4]));
	return { root: group(black(card([0, 0, 0], UP, [8, 8])), slat), slat };
}

const SITES = [
	// open: no part of the panel is behind the slat
	[3.6, 0.02, 1.8] as const,
	// fully shadowed by the slat
	[0.8, 0.02, 0.2] as const,
	// penumbra: the slat's edge clips part of the emitter
	[2.3, 0.02, 0.2] as const,
];

const board = (sites: readonly (readonly number[])[], level: DisplayRequest['level']): DisplayRequest => ({
	level, sites: sites.map((site) => [...site] as [number, number, number]), charts: null, sky: null, components: true,
});

function decodeBank(irradiance: Uint16Array, exponent: number, site: number, texel: number): Rgb {
	const o = 4 * tileOffset(site, texel, STRIDE);
	const s = 2 ** -exponent;
	return [0, 1, 2].map((c) => DataUtils.fromHalfFloat(irradiance[o + c]!) * s) as Rgb;
}

const directAt = (display: DisplayProduct, site: number) => {
	const at = (site * NORMALS.length + UP_TILE) * 3;
	return [0, 1, 2].map((c) => display.components!.direct[at + c]!);
};

async function solveDisplay(
	engine: DiffuseEngine,
	world: ReturnType<typeof opticalWorld>,
	lights: readonly DiffuseLight[],
	changes = world.take(),
	sites: readonly (readonly number[])[] = SITES,
	fog?: readonly FogVolume[],
) {
	const result = await engine.update(world.scene, {
		reflectance: world.reflectance(),
		sources: {
			sky: null,
			...(fog ? { fog } : {}),
			lights,
			key: lights.map((light) => `${light.key}:${'shadow' in light ? light.shadow : 'p'}`).join('|'),
		},
		receivers: [], changes, gatherRays: 0, display: board(sites, 'fine'),
	});
	if (result === 'cancelled') throw new Error('cancelled');
	return result.display!;
}

// ---- independent G1 quadrature reference ----

type Blocker = {
	readonly axis: 0 | 1 | 2;
	readonly at: number;
	readonly a: readonly [number, number];
	readonly b: readonly [number, number];
};

function blocked(p: Vec3, q: Vec3, blockers: readonly Blocker[]): boolean {
	for (const blocker of blockers) {
		const k = blocker.axis;
		const denominator = q[k] - p[k];
		if (denominator === 0) continue;
		const t = (blocker.at - p[k]) / denominator;
		if (!(t > 1e-9 && t < 1 - 1e-9)) continue;
		const [i, j] = k === 0 ? [1, 2] : k === 1 ? [0, 2] : [0, 1];
		const x = p[i]! + t * (q[i]! - p[i]!);
		const y = p[j]! + t * (q[j]! - p[j]!);
		if (x >= blocker.a[0] && x <= blocker.a[1] && y >= blocker.b[0] && y <= blocker.b[1]) return true;
	}
	return false;
}

/** ∫ L cos_r cos_l / r² V dA for a downward emitter, midpoint quadrature. */
function horizontalEmitterIrradiance(
	emitter: { readonly h: number; readonly cx: number; readonly cz: number; readonly hx: number; readonly hz: number; readonly disc?: boolean },
	p: Vec3,
	n: Vec3,
	blockers: readonly Blocker[],
	cells = 192,
) {
	let open = 0;
	let shadowed = 0;
	const sx = (2 * emitter.hx) / cells;
	const sz = (2 * emitter.hz) / cells;
	for (let i = 0; i < cells; i++) for (let j = 0; j < cells; j++) {
		const x = -emitter.hx + (i + 0.5) * sx;
		const z = -emitter.hz + (j + 0.5) * sz;
		if (emitter.disc && x * x + z * z > emitter.hx * emitter.hx) continue;
		const q: Vec3 = [emitter.cx + x, emitter.h, emitter.cz + z];
		const d: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
		const r2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
		const r = Math.sqrt(r2);
		const cosR = (d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) / r;
		const cosL = d[1] / r;
		if (!(cosR > 0 && cosL > 0)) continue;
		const value = (cosR * cosL * sx * sz) / r2;
		open += value;
		if (!blocked(p, q, blockers)) shadowed += value;
	}
	return { open, shadowed, lit: open > 0 ? shadowed / open : 1 };
}

describe('G1 settled direct scope and handoff', () => {
	it('replaces only the Area preview and follows authored shadow and fog policy', () => {
		const plain: DiffuseLight = { kind: 'point', key: 'plain', position: [0, 2, 0], intensity: [100, 100, 100] };
		const distant: DiffuseLight = { kind: 'distant', key: 'sun', direction: [0, -1, 0], irradiance: [1, 1, 1] };
		expect(settledDirect([PANEL, PENDANT, plain, distant]).sources.map((source) => [source.key, source.preview])).toEqual([
			['panel', 'area-ltc-open'],
		]);
		// A profiled Point's raster color node already carries the Type C factor.
		expect(settledDirect([PENDANT]).sources).toEqual([]);
		// In clear air an authored castShadow:false Area keeps its open raster term.
		expect(settledDirect([{ ...PANEL, shadow: false }]).sources).toEqual([]);
		// In fog the preview has no transmittance node, so every Area is replaced.
		expect(settledDirect([{ ...PANEL, shadow: false }], FOG).sources).toHaveLength(1);
		expect(settledDirect([PANEL], FOG).volumetric).toBe(true);
	});

	it('agrees with the independent estimator, packed bank and environment bank', async () => {
		const { root } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const sources: DiffuseSources = { sky: null, lights: [PANEL], key: 'panel' };
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 512, offset: 0, seed: 7 });
		const result = await engine.update(world.scene, {
			reflectance: world.reflectance(), sources, receivers: [], changes: world.take(), gatherRays: 0, display: board(SITES, 'fine'),
		});
		if (result === 'cancelled') throw new Error('cancelled');
		const display = result.display!;
		expect(display.stats.direct.sources).toBe(1);
		expect(display.stats.direct.rays).toBe(SITES.length * 512);
		expect(display.direct).not.toBeNull();
		// Every sample at the open site is unoccluded: the correction is bitwise zero.
		expect(directAt(display, 0)).toEqual([0, 0, 0]);

		const source: DirectSource = { kind: 'rect', id: 'panel', emitter: PANEL.emitter, radiance: PANEL.radiance };
		for (const i of [1, 2]) {
			const receiver = { position: [...SITES[i]!] as Vec3, normal: UP_NORMAL, positionError: 0 };
			const plain = estimateDirect(world.scene, source, receiver, { samples: 16_384, seed: 5, branch: 'plain' });
			const open = previewIrradiance(settledDirect([PANEL]), SITES[i], UP_NORMAL)[0]!;
			const installed = open + directAt(display, i)[0]!;
			const sigma = plain.standardError * Math.sqrt(16_384 / 512 + 1) + 1e-9;
			expect(Math.abs(installed - plain.irradiance[0])).toBeLessThan(4 * sigma + 0.01 * open);
			expect(directAt(display, i)[0]).toBeLessThan(0);
		}
		const shadowedOpen = previewIrradiance(settledDirect([PANEL]), SITES[1], UP_NORMAL)[0]!;
		expect(directAt(display, 1)[0]).toBeLessThan(-0.1 * shadowedOpen);

		const bank = display.direct!;
		const packed = decodeBank(bank.irradiance, bank.exponent, 1, UP_TILE);
		const component = directAt(display, 1)[0]!;
		expect(Math.abs(packed[0]! - component)).toBeLessThan(2e-3 * Math.abs(component));
		expect(decodeBank(display.irradiance, display.exponent, 1, UP_TILE)).toEqual([0, 0, 0]);
	});
});

describe('G1 retained direct samples and invalidation', () => {
	it('retains repaint and radiometric edits, recasts emitter frame changes', async () => {
		const { root } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const options = { rays: 64, maxRays: 64, shadowRays: 64, offset: 0, seed: 3 };
		const warm = new DiffuseEngine(options);
		const first = await solveDisplay(warm, world, [PANEL]);
		const samples = SITES.length * options.shadowRays;
		expect(first.stats.direct.rays).toBe(samples);
		expect(first.stats.direct.recast).toBe(0);

		const repaint = await solveDisplay(warm, world, [PANEL], []);
		expect(repaint.stats.direct.rays).toBe(0);
		expect(repaint.stats.direct.recast).toBe(0);
		expect(repaint.stats.direct.retained).toBe(samples);
		expect(Array.from(repaint.components!.direct)).toEqual(Array.from(first.components!.direct));

		const brighter: DiffuseLight = { ...PANEL, radiance: [PANEL.radiance[0] * 2, PANEL.radiance[1] * 2, PANEL.radiance[2] * 2] };
		const scaled = await solveDisplay(warm, world, [brighter], []);
		expect(scaled.stats.direct.recast).toBe(0);
		expect(scaled.stats.direct.retained).toBe(samples);
		expect(directAt(scaled, 2)[0]!).toBeCloseTo(2 * directAt(first, 2)[0]!, 5);

		const moved: DiffuseLight = { ...PANEL, emitter: rectFromFrame([0.4, 2, 0], [1, 0, 0], [0, 0, -1], 1.2, 1.2) };
		const warmMoved = await solveDisplay(warm, world, [moved], []);
		expect(warmMoved.stats.direct.recast).toBe(samples);
		expect(warmMoved.stats.direct.retained).toBe(0);
		const coldMoved = await solveDisplay(new DiffuseEngine(options), world, [moved], []);
		expect(directAt(warmMoved, 1)).toEqual(directAt(coldMoved, 1));
		expect(directAt(warmMoved, 2)).toEqual(directAt(coldMoved, 2));

		const turned: DiffuseLight = { ...moved, emitter: rectFromFrame([0.4, 2, 0], [0, 0, 1], [1, 0, 0], 1.2, 1.2) };
		expect((await solveDisplay(warm, world, [turned], [])).stats.direct.recast).toBe(samples);
	});

	it('recasts only segments crossing a moved blocker and matches a cold solve', async () => {
		const { root, slat } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const options = { rays: 64, maxRays: 64, shadowRays: 64, offset: 0, seed: 3 };
		const warm = new DiffuseEngine(options);
		const cold = await solveDisplay(warm, world, [PANEL]);
		const samples = cold.stats.direct.rays;
		expect(samples).toBe(SITES.length * options.shadowRays);

		slat.position.x += 0.4;
		await world.install();
		const moved = await solveDisplay(warm, world, [PANEL]);
		expect(moved.stats.direct.rays).toBeGreaterThan(0);
		expect(moved.stats.direct.rays).toBeLessThan(0.8 * samples);
		const movedCold = await solveDisplay(new DiffuseEngine(options), world, [PANEL], []);
		const diff = Array.from(moved.components!.direct).map((value, i) =>
			Math.abs(value - movedCold.components!.direct[i]!),
		);
		expect(Math.max(...diff)).toBeLessThan(1e-9);
		expect(Array.from(moved.components!.direct)).not.toEqual(Array.from(cold.components!.direct));
	});

	it('honours authored Area and Point shadow switches against cold solves', async () => {
		const { root } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const areaOptions = { rays: 64, maxRays: 64, shadowRays: 32, offset: 0, seed: 3 };
		const areaEngine = new DiffuseEngine(areaOptions);
		const shadowed = await solveDisplay(areaEngine, world, [PANEL]);
		expect(shadowed.stats.direct.sources).toBe(1);
		expect(shadowed.direct).not.toBeNull();
		expect(directAt(shadowed, 1)[0]!).toBeLessThan(
			-0.9 * previewIrradiance(settledDirect([PANEL]), SITES[1], UP_NORMAL)[0]!,
		);

		const off = await solveDisplay(areaEngine, world, [{ ...PANEL, shadow: false }], []);
		expect(off.stats.direct.sources).toBe(0);
		expect(off.stats.direct.rays).toBe(0);
		expect(off.direct).toBeNull();
		expect(directAt(off, 1)).toEqual([0, 0, 0]);

		const on = await solveDisplay(areaEngine, world, [PANEL], []);
		const areaCold = await solveDisplay(new DiffuseEngine(areaOptions), world, [PANEL], []);
		expect(on.stats.direct.sources).toBe(1);
		expect(directAt(on, 1)).toEqual(directAt(areaCold, 1));
		expect(directAt(on, 2)).toEqual(directAt(areaCold, 2));

		const lamp: DiffuseLight = { kind: 'point', key: 'lamp', position: [0.6, 2, 0], intensity: [100, 100, 100], decay: 2, range: 0, shadow: true };
		const receivers = [
			{ position: [0.6, 0.02, 0.2] as Vec3, normal: UP },
			{ position: [2.3, 0.02, 0.2] as Vec3, normal: UP },
		];
		const pointEngine = () => new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 32, offset: 0, seed: 4 });
		const runPoint = async (lights: DiffuseLight[], solve = pointEngine()) => {
			const result = await solve.update(world.scene, {
				reflectance: world.reflectance(),
				sources: {
					sky: null,
					lights,
					key: lights.map((light) => `${light.key}:${'shadow' in light ? light.shadow : '-'}`).join('|'),
				},
				receivers,
				changes: world.take(),
				gatherRays: 0,
			});
			if (result === 'cancelled') throw new Error('cancelled');
			return result.receivers.direct;
		};
		const warmPoint = pointEngine();
		const pointShadowed = await runPoint([lamp], warmPoint);
		expect(pointShadowed[0]!).toBeLessThan(0.01 * pointShadowed[3]!);
		const pointOpen = await runPoint([{ ...lamp, shadow: false }], warmPoint);
		expect(pointOpen[0]!).toBeGreaterThan(1.5 * pointOpen[3]!);
		const warmOn = await runPoint([lamp], warmPoint);
		const coldOn = await runPoint([lamp]);
		expect(Array.from(warmOn)).toEqual(Array.from(coldOn));
	});
});

describe('G1 fogged direct', () => {
	it('replaces the unattenuated preview in fog and matches independent attenuation quadrature', async () => {
		const { root } = occludedWorld();
		const world = opticalWorld([root]);
		await world.install();
		const engine = new DiffuseEngine({ rays: 64, maxRays: 64, shadowRays: 32, offset: 0, seed: 12 });
		const result = await engine.update(world.scene, {
			reflectance: world.reflectance(), sources: { sky: null, fog: FOG, lights: [PANEL], key: 'fogged-panel' },
			receivers: [], changes: world.take(), gatherRays: 0, display: board(SITES, 'fine'),
		});
		if (result === 'cancelled') throw new Error('cancelled');
		const display = result.display!;
		expect(directAt(display, 0)[0]).not.toBe(0);

		const samples = 4096;
		for (const [i, site] of SITES.entries()) {
			let sum = 0;
			for (let k = 0; k < samples; k++) {
				const sample = sampleEmitter(PANEL.emitter, site, ((k % 64) + 0.5) / 64, (Math.floor(k / 64) + 0.5) / 64);
				if (sample === null) continue;
				const cos = UP_NORMAL[0] * sample.direction[0] + UP_NORMAL[1] * sample.direction[1] + UP_NORMAL[2] * sample.direction[2];
				if (!(cos > 0)) continue;
				const medium = Math.exp(-fogDepth(FOG, site, sample.direction, sample.distance));
				const t = visibility(world.scene, site, sample.direction, sample.point);
				const g = (cos * sample.cosLight) / (sample.distance * sample.distance * sample.pdfArea);
				sum += (g * medium * t[0]!) / samples;
			}
			const installed = previewIrradiance(settledDirect([PANEL], FOG), site, UP_NORMAL)[0]! + directAt(display, i)[0]!;
			const expected = PANEL.radiance[0]! * sum;
			expect(Math.abs(installed - expected) / Math.max(expected, 1)).toBeLessThan(0.025);
		}
	});
});

describe('G1 estimator against analytic quadrature', () => {
	const floor = () => card([0, 0, 0], UP, 8);
	const rect = (s: number, cx = 0): Extract<DirectSource, { kind: 'rect' }> => ({
		kind: 'rect', id: `rect-${s}-${cx}`, emitter: { kind: 'rect', center: [cx, HEIGHT, 0], u: [s, 0, 0], v: [0, 0, s] }, radiance: [1, 1, 1],
	});
	const receiver = (x: number, z = 0, normal: Vec3 = UP) => ({ position: [x, 0, z] as Vec3, normal, positionError: 1e-7 });
	const within = (estimate: DirectEstimate, reference: number, floorTolerance = 2e-4) =>
		Math.abs(estimate.irradiance[0]! - reference) <=
		4 * estimate.standardError + floorTolerance * Math.max(1, reference);

	it('matches analytic penumbra widening and a contact umbra', async () => {
		const widths: Record<string, number> = {};
		for (const [s, hb] of [[0.1, 0.5], [0.1, 1.0], [0.2, 0.5]] as const) {
			const world = opticalWorld([group(floor(), card([-2, hb, 0], UP, [4, 4]))]);
			await world.install();
			const blocker: Blocker = { axis: 1, at: hb, a: [-4, 0], b: [-2, 2] };
			const source = rect(s);
			const half = (s * hb) / (HEIGHT - hb);
			const xs = Array.from({ length: 21 }, (_, i) => -1.5 * half + (3 * half * i) / 20);
			const profile = xs.map((x) => {
				const r = receiver(x);
				const estimate = estimateDirect(world.scene, source, r, { samples: 256, seed: 7, branch: 'plain' });
				const reference = horizontalEmitterIrradiance(
					{ h: HEIGHT, cx: 0, cz: 0, hx: s, hz: s },
					r.position,
					UP,
					[blocker],
					192,
				);
				expect(within(estimate, reference.shadowed)).toBe(true);
				return { x, lit: estimate.litFraction };
			});
			expect(profile[0]!.lit).toBe(0);
			expect(profile[profile.length - 1]!.lit).toBe(1);
			const cross = (level: number) => {
				for (let i = 1; i < profile.length; i++) {
					const a = profile[i - 1]!;
					const b = profile[i]!;
					if (a.lit <= level && b.lit >= level)
						return a.x + ((level - a.lit) / (b.lit - a.lit || 1)) * (b.x - a.x);
				}
				return NaN;
			};
			widths[`s=${s},hb=${hb}`] = cross(0.9) - cross(0.1);
		}
		expect(widths['s=0.1,hb=1']!).toBeGreaterThan(1.5 * widths['s=0.1,hb=0.5']!);
		expect(widths['s=0.2,hb=0.5']!).toBeGreaterThan(1.5 * widths['s=0.1,hb=0.5']!);

		const boxWorld = opticalWorld([group(floor(), restingBox(0, 0, [0.3, 0.3, 0.3]))]);
		await boxWorld.install();
		const blockers: Blocker[] = [
			{ axis: 1, at: 0.3, a: [-0.15, 0.15], b: [-0.15, 0.15] },
			{ axis: 0, at: -0.15, a: [0, 0.3], b: [-0.15, 0.15] },
			{ axis: 0, at: 0.15, a: [0, 0.3], b: [-0.15, 0.15] },
			{ axis: 2, at: -0.15, a: [-0.15, 0.15], b: [0, 0.3] },
			{ axis: 2, at: 0.15, a: [-0.15, 0.15], b: [0, 0.3] },
		];
		const rows = [1e-4, 1e-3, 0.01, 0.05, 0.2, 0.6].map((gap) => {
			const r = receiver(0.15 + gap);
			const estimate = estimateDirect(boxWorld.scene, rect(0.25, -0.6), r, { samples: 256, seed: 11, branch: 'plain' });
			const reference = horizontalEmitterIrradiance(
				{ h: HEIGHT, cx: -0.6, cz: 0, hx: 0.25, hz: 0.25 },
				r.position,
				UP,
				blockers,
				192,
			);
			expect(within(estimate, reference.shadowed)).toBe(true);
			return { lit: estimate.litFraction, uncertain: estimate.uncertain };
		});
		expect(rows[0]!.lit).toBe(0);
		expect(rows.every((row) => row.uncertain === 0)).toBe(true);
		for (let i = 1; i < rows.length; i++) expect(rows[i]!.lit).toBeGreaterThanOrEqual(rows[i - 1]!.lit - 0.02);
	});

	it('handles finite endpoints, the control branch and artistic labels', async () => {
		const source = rect(0.2);
		const r = receiver(0.1);
		const flush = opticalWorld([group(floor(), card([0, HEIGHT, 0], [0, -1, 0], 6))]);
		await flush.install();
		expect(estimateDirect(flush.scene, source, r, { samples: 64, seed: 1 }).litFraction).toBe(1);
		const nearEmitter = opticalWorld([group(floor(), card([0, HEIGHT - 1e-3, 0], [0, -1, 0], 1))]);
		await nearEmitter.install();
		expect(estimateDirect(nearEmitter.scene, source, r, { samples: 64, seed: 1 }).litFraction).toBe(0);
		const nearReceiver = opticalWorld([group(floor(), card([0.1, 1e-4, 0], UP, 0.05))]);
		await nearReceiver.install();
		expect(estimateDirect(nearReceiver.scene, source, r, { samples: 64, seed: 1 }).litFraction).toBe(0);
		const open = opticalWorld([group(floor())]);
		await open.install();
		expect(estimateDirect(open.scene, source, r, { samples: 64, seed: 1 }).litFraction).toBe(1);
		const sample = sampleEmitter(rect(0.2).emitter as RectEmitter, [0, 0, 0], 0.25, 0.75)!;
		const work = { rays: 0, triangles: 0 };
		expect(traceSample(open.scene, receiver(0), sample, {}, work)).toEqual([1, 1, 1]);
		expect(work.rays).toBe(1);
		const control = estimateDirect(open.scene, rect(0.3), receiver(0.4, 0.1), {
			samples: 64,
			seed: 2,
			branch: 'control',
		});
		expect(control.irradiance[0]).toBeCloseTo(control.open![0], 12);
		expect(control.standardError).toBe(0);
		const off = estimateDirect(open.scene, rect(0.2), receiver(0), { samples: 16, seed: 1, shadow: false });
		expect(off.quality).toBe('artistic');
		expect(off.labels).toContain('artistic-shadow-off');
		expect(off.litFraction).toBe(1);
		const reach = estimateDirect(
			open.scene,
			{ kind: 'point', id: 'p', position: [0, 3, 0], intensity: [100, 100, 100], reach: 5 },
			receiver(2),
			{ samples: 1, seed: 1 },
		);
		expect(reach.quality).toBe('artistic');
		expect(reach.labels).toContain('artistic-reach');
	});

	it('follows punctual limits and integrates a profiled point to table flux', async () => {
		const world = opticalWorld([group(floor())]);
		await world.install();
		const point: DirectSource = { kind: 'point', id: 'p', position: [0, 2, 0], intensity: [100, 100, 100] };
		for (const tilt of [0, 30, 60, 85]) {
			const t = (tilt * Math.PI) / 180;
			const e = estimateDirect(world.scene, point, receiver(0, 0, [Math.sin(t), Math.cos(t), 0]), {
				samples: 1,
				seed: 0,
			});
			expect(e.irradiance[0]).toBeCloseTo((100 * Math.cos(t)) / 4, 10);
		}
		const s = 0.005;
		const small = estimateDirect(
			world.scene,
			{ ...rect(s), radiance: [100 / (4 * s * s), 0, 0] },
			receiver(0),
			{ samples: 64, seed: 0, branch: 'control' },
		);
		expect(small.irradiance[0]! / 25).toBeCloseTo(1 - (4 / 3) * (s / HEIGHT) ** 2, 9);

		const table: PhotometricTable = {
			format: 'lm63-type-c',
			vertical: Array.from({ length: 19 }, (_, i) => i * 10),
			horizontal: [0, 45, 90, 135, 180],
			candela: [0, 45, 90, 135, 180].map((c) => Array.from({ length: 19 }, (_, i) => 200 + 800 * Math.exp(-(((i * 10 - 40) / 15) ** 2)) * (c === 90 ? 1 : 0.6))),
			multiplier: 1.5, license: 'CC0-1.0',
		};
		const profile = (out: Vec3) => {
			const { gamma, c } = photometricAngles(out);
			return tableIntensity(table, gamma, c);
		};
		const source: DirectSource = { kind: 'point', id: 'ies', position: [0, 0, 0], intensity: [1.5, 1.5, 1.5], profile };
		const R = 3;
		const n = 90;
		let flux = 0;
		let best = { value: -1, dir: [0, 0, 0] as Vec3 };
		for (let i = 0; i < n; i++) {
			const cosT = 1 - (2 * (i + 0.5)) / n;
			const sinT = Math.sqrt(1 - cosT * cosT);
			for (let j = 0; j < 2 * n; j++) {
				const phi = ((j + 0.5) / (2 * n)) * 2 * Math.PI;
				const dir: Vec3 = [sinT * Math.cos(phi), sinT * Math.sin(phi), cosT];
				const e = estimateDirect(
					world.scene,
					source,
					{ position: [dir[0] * R, dir[1] * R, dir[2] * R], normal: [-dir[0], -dir[1], -dir[2]], positionError: 0 },
					{ samples: 1, seed: 0, shadow: false },
				);
				flux += e.irradiance[0]! * R * R * (2 / n) * (Math.PI / n);
				if (e.irradiance[0]! > best.value) best = { value: e.irradiance[0]!, dir };
			}
		}
		const expected = 1.5 * integrateTable(table);
		expect(Math.abs(flux - expected) / expected).toBeLessThan(2e-3);
		const peak = tablePeak(table);
		const found = photometricAngles(best.dir);
		expect(Math.abs(found.gamma - peak.gamma)).toBeLessThan(4);
		expect(Math.min(Math.abs(found.c - 90), Math.abs(found.c - 270))).toBeLessThan(4);
	});

	it('certifies a half-covered solar disc behind a straight edge through the receiver', async () => {
		const world = opticalWorld([group(card([0, 0.5, -50], [0, 0, 1], [200, 100 + 1e-9]))]);
		await world.install();
		const sun: DirectSource = {
			kind: 'cone',
			id: 'sun',
			emitter: {
				kind: 'cone',
				direction: [0, Math.sin(Math.atan2(50.5, 50)), -Math.cos(Math.atan2(50.5, 50))],
				angularRadius: 0.0046,
			},
			radiance: [1, 1, 1],
		};
		const e = estimateDirect(world.scene, sun, { position: [0, 0, 0], normal: UP, positionError: 0 }, { samples: 1024, seed: 4 });
		expect(Math.abs(e.litFraction - 0.5)).toBeLessThan(0.03);
	});
});
