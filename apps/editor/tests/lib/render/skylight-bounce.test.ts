import { describe, expect, it } from 'vitest';
import {
	BoxGeometry,
	DataUtils,
	DirectionalLight,
	Group,
	Mesh,
	MeshBasicMaterial,
	PointLight,
	Scene,
} from 'three';
import { beginBounceScene, CAPTURE_NORMAL_BIAS } from '$lib/render/skylight/bounce-capture';
import { integrateAtlas, type Site } from '$lib/render/skylight/atlas';
import { integrateBounce } from '$lib/render/skylight/bounce';
import { type HitRange, storeHitRadiance, UNSHADED } from '$lib/render/skylight/bounce-hit-plan';
import {
	directions,
	DIRECTION_COUNT,
	dot,
	IRRADIANCE_SIZE,
	siteGrid,
	sitePosition,
} from '$lib/render/skylight/sampling';
import { acquireSurfaceVisibility } from '$lib/render/skylight/surface-field';
import { SURFACE_NORMALS } from '$lib/render/skylight/surface-layout';
import type { SurfaceSnapshot, SurfaceTriangle } from '$lib/render/skylight/surface-meshes';
import { createSurfaceOcclusion } from '$lib/render/skylight/surface-rays';
import type { Vec3 } from '$lib/render/atmosphere/types';

const frame = { up: [0, 1, 0], east: [1, 0, 0], north: [0, 0, -1] } as const;
function sky(value: number) {
	return {
		field: {
			width: 2,
			height: 2,
			observerHeightMeters: 0,
			frame,
			profileKey: '',
			sourcesKey: '',
			recipeKey: '',
			data: new Float32Array(12).fill(value),
		},
		ground: [value, value, value] as const,
	};
}

const half = (value: number) => DataUtils.fromHalfFloat(value);
const stride = IRRADIANCE_SIZE + 2;
const firstTexel = (texel: number) =>
	(Math.floor(texel / stride) * 16 * stride + (texel % stride)) * 4;

function quad(a: Vec3, b: Vec3, c: Vec3, d: Vec3): SurfaceTriangle[] {
	return [
		{ a, b, c, coverage: null },
		{ a, b: c, c: d, coverage: null },
	];
}

describe('LF6 one diffuse bounce', () => {
	it('reproduces LF5 exactly where every direction escapes', () => {
		const grid = siteGrid({ min: [0, 0, 0], max: [0, 0, 0] });
		const site: Site = {
			origin: [0, 0, 0],
			active: true,
			depth: new Float32Array(DIRECTION_COUNT).fill(1),
			hit: new Uint8Array(DIRECTION_COUNT),
		};
		const direct = integrateAtlas({ grid, sites: [site], sky: sky(1) });
		const bounce = integrateBounce({
			grid,
			sites: [site],
			sky: sky(1),
			radiance: [new Float32Array(3 * DIRECTION_COUNT).fill(5)],
		});
		expect(bounce.exponent).not.toBe(direct.exponent);
		for (let texel = 0; texel < stride ** 2; texel++) {
			const offset = firstTexel(texel);
			const a = half(direct.irradiance[offset]!) * 2 ** -direct.exponent;
			const b = half(bounce.irradiance[offset]!) * 2 ** -bounce.exponent;
			expect(Math.abs(a - b)).toBeLessThan(2e-3 * Math.PI);
		}
	});

	it('replaces each blocked sky direction by the hit radiance, once', () => {
		const grid = siteGrid({ min: [0, 0, 0], max: [0, 0, 0] });
		const hit = new Uint8Array(DIRECTION_COUNT);
		// Everything below the horizon is a lit floor of radiance 2 (red only).
		for (const [j, { direction }] of directions.entries()) hit[j] = direction[1] < 0 ? 1 : 0;
		const radiance = new Float32Array(3 * DIRECTION_COUNT);
		for (let j = 0; j < DIRECTION_COUNT; j++) radiance[3 * j] = 2;
		const result = integrateBounce({
			grid,
			sites: [{ origin: [0, 0, 0], active: true, depth: new Float32Array(DIRECTION_COUNT), hit }],
			sky: sky(0),
			radiance: [radiance],
		});
		// The octahedral tile's -Y texel sees only the floor: E = pi L.
		const down = firstTexel((stride / 2) * stride + stride / 2);
		const value = (channel: number) => half(result.irradiance[down + channel]!) * 2 ** -result.exponent;
		expect(value(0)).toBeGreaterThan(0);
		expect(value(1)).toBe(0);
		expect(result.stats.siteHits).toBe(hit.reduce((sum, value) => sum + value, 0));
	});

	it('reports signed nearest hits for both triangle faces', () => {
		const { closest } = createSurfaceOcclusion(quad([1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]));
		const inverse = (ray: Vec3): Vec3 => [1 / ray[0], 1 / ray[1], 1 / ray[2]];
		const plus: Vec3 = [1, 0, 0];
		const minus: Vec3 = [-1, 0, 0];
		const a = closest([0, 0, 0], plus, inverse(plus));
		const b = closest([2, 0, 0], minus, inverse(minus));
		expect(Math.abs(a)).toBeCloseTo(1, 6);
		expect(Math.abs(b)).toBeCloseTo(1, 6);
		expect(Math.sign(a)).toBe(-Math.sign(b));
		expect(closest([0, 0, 0], minus, inverse(minus))).toBe(0);
		const facing: [number, number, number] = [0, 0, 0];
		closest([2, 0, 0], minus, inverse(minus), facing);
		expect(facing[0]).toBe(1);
		closest([0, 0, 0], plus, inverse(plus), facing);
		expect(facing[0]).toBe(-1);
	});

	it('finds the same nearest hit as an exhaustive search', () => {
		let seed = 7;
		const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 4 - 2;
		const point = (): Vec3 => [random(), random(), random()];
		const triangles: SurfaceTriangle[] = Array.from({ length: 300 }, () => {
			const a = point();
			const at = (): Vec3 => [a[0] + random() / 4, a[1] + random() / 4, a[2] + random() / 4];
			return { a, b: at(), c: at(), coverage: null };
		});
		const { closest } = createSurfaceOcclusion(triangles);
		const exhaustive = createSurfaceOcclusion;
		let hits = 0;
		for (let ray = 0; ray < 400; ray++) {
			const origin = point();
			const raw = point();
			const length = Math.hypot(...raw);
			const direction: Vec3 = [raw[0] / length, raw[1] / length, raw[2] / length];
			const inverse: Vec3 = [1 / direction[0], 1 / direction[1], 1 / direction[2]];
			let best = Infinity;
			for (const triangle of triangles) {
				const t = Math.abs(exhaustive([triangle]).closest(origin, direction, inverse));
				if (t > 0 && t < best) best = t;
			}
			const found = Math.abs(closest(origin, direction, inverse));
			expect(found).toBeCloseTo(best === Infinity ? 0 : best, 9);
			if (found > 0) hits++;
		}
		expect(hits).toBeGreaterThan(40);
	});

	it('gives a chart sample with no witness its chart\'s mean radiance', () => {
		const receiver = quad([0, 0, 1], [0, 0, 0], [0, 1, 0], [0, 1, 1]);
		const wall = quad([3, -1, -24], [3, -1, 2], [3, 2, 2], [3, 2, -24]);
		const snapshot: SurfaceSnapshot = {
			// A lintel hides the far wall from the chart's upper samples.
			triangles: [...receiver, ...wall, ...quad([0, 0.4, -0.2], [2.9, 0.4, -0.2], [2.9, 2, -0.2], [0, 2, -0.2])],
			provisional: 0,
			meshes: [{ index: 0, charts: receiver.map((_, triangle) => ({ triangle, side: 1 })) }],
		};
		const surface = acquireSurfaceVisibility(snapshot);
		const chart = surface.charts[0]!;
		const { closest } = createSurfaceOcclusion(snapshot.triangles);
		const grid = siteGrid({ min: [-0.5, -1, -24], max: [3.5, 2, 2] }, 256);
		const sites: Site[] = [];
		const radiance: (Float32Array | null)[] = [];
		for (let index = 0; index < grid.count; index++) {
			const origin = sitePosition(grid, index);
			// Only sites far down the wall's -z end can witness it.
			const active = origin[0] > 0.05 && origin[0] < 2.95 && origin[2] < -12;
			const depth = new Float32Array(DIRECTION_COUNT).fill(1);
			const hit = new Uint8Array(DIRECTION_COUNT);
			const captured = new Float32Array(3 * DIRECTION_COUNT);
			for (const [j, { direction }] of directions.entries()) {
				const t = closest(origin, direction, [1 / direction[0], 1 / direction[1], 1 / direction[2]]);
				if (t === 0) continue;
				depth[j] = Math.abs(t) / grid.far;
				hit[j] = t > 0 ? 1 : 2;
				captured.set([1, 1, 1], 3 * j);
			}
			sites.push({ origin, active, depth, hit });
			radiance.push(active ? captured : null);
		}
		const result = integrateBounce({ grid, sites, radiance, sky: sky(0), surface });
		expect(result.stats.resolved).toBeGreaterThan(0);
		expect(result.stats.unresolvedSamples).toBeGreaterThan(0);
		for (let sample = chart.offset; sample < chart.offset + chart.width * chart.height; sample++) {
			const red = half(result.surface!.values[4 * (SURFACE_NORMALS * sample + 4)]!);
			expect(red).toBeGreaterThan(0);
		}
	});

	// The thin case adds the wall's sunlit outer leaf 0.1 m behind it, seen by
	// sites outside; its radiance must never cross the wall into the chart.
	it.each([
		['a single wall', false],
		['a thin wall lit on its far side', true],
	])('gathers %s into a vertical chart from sites that see the same face', (_, thin) => {
		// Receiver: the plane x = 0 facing +x. Reflector: a wide wall at x = 2 facing -x.
		const receiver = quad([0, 0, 1], [0, 0, 0], [0, 1, 0], [0, 1, 1]);
		const wall = quad([2, -1, -1], [2, -1, 2], [2, 2, 2], [2, 2, -1]);
		const outer = thin ? quad([2.1, -1, -1], [2.1, 2, -1], [2.1, 2, 2], [2.1, -1, 2]) : [];
		const snapshot: SurfaceSnapshot = {
			triangles: [...receiver, ...wall, ...outer],
			provisional: 0,
			meshes: [{ index: 0, charts: receiver.map((_, triangle) => ({ triangle, side: 1 })) }],
		};
		const surface = acquireSurfaceVisibility(snapshot);
		expect(surface.charts).toHaveLength(1);
		const chart = surface.charts[0]!;
		expect(chart.normal[0]).toBeCloseTo(1, 6);
		const { closest } = createSurfaceOcclusion(snapshot.triangles);
		const grid = siteGrid({ min: [0, -1, -1], max: [thin ? 8 : 2, 2, 2] }, 256);
		const sites: Site[] = [];
		const radiance: (Float32Array | null)[] = [];
		const L = [0.8, 0.2, 0.1];
		const OUTSIDE = [200, 200, 200];
		for (let index = 0; index < grid.count; index++) {
			const origin = sitePosition(grid, index);
			const inside = (origin[0] > 0.05 && origin[0] < 1.95) || (thin && origin[0] > 2.15);
			const depth = new Float32Array(DIRECTION_COUNT).fill(1);
			const hit = new Uint8Array(DIRECTION_COUNT);
			const captured = new Float32Array(3 * DIRECTION_COUNT);
			for (const [j, { direction }] of directions.entries()) {
				const t = closest(origin, direction, [1 / direction[0], 1 / direction[1], 1 / direction[2]]);
				if (t === 0) continue;
				depth[j] = Math.abs(t) / grid.far;
				hit[j] = t > 0 ? 1 : 2;
				const point = origin.map((value, axis) => value + Math.abs(t) * direction[axis]!);
				if (Math.abs(point[0]! - 2) < 1e-6) captured.set(L, 3 * j);
				if (Math.abs(point[0]! - 2.1) < 1e-6) captured.set(OUTSIDE, 3 * j);
			}
			sites.push({ origin, active: inside, depth, hit });
			radiance.push(inside ? captured : null);
		}
		const result = integrateBounce({ grid, sites, radiance, sky: sky(0), surface });
		expect(result.stats.resolved).toBeGreaterThan(0.95 * result.stats.chartHits);
		// Reference: the same quadrature over the wall's solid angle.
		const centre = chart.offset + Math.floor(chart.height / 2) * chart.width + Math.floor(chart.width / 2);
		const words = DIRECTION_COUNT / 32;
		let expected = 0;
		for (const [j, { direction, omega }] of directions.entries()) {
			if (dot(direction, chart.normal) <= 0) continue;
			if ((surface.escaped[centre * words + (j >>> 5)]! >>> (j & 31)) & 1) continue;
			expected += dot(direction, chart.normal) * omega;
		}
		const offset = 4 * (SURFACE_NORMALS * centre + 4);
		const red = half(result.surface!.values[offset]!) * result.surface!.decode;
		const green = half(result.surface!.values[offset + 1]!) * result.surface!.decode;
		expect(expected).toBeGreaterThan(1);
		expect(Math.abs(red - L[0]! * expected)).toBeLessThan(0.03 * L[0]! * expected);
		expect(red / green).toBeCloseTo(L[0]! / L[1]!, 1);
	});
});

describe('LF6 hit radiance range', () => {
	const decoded = (values: Uint16Array, range: HitRange, at: number) => half(values[at]!) / range.scale;

	it('stores hits past half range and rescales earlier hits exactly', () => {
		const values = new Uint16Array(9);
		const range: HitRange = { scale: 0, peak: 0 };
		// A dim first unit sets the scale; a surface 10⁶ brighter arrives later.
		expect(storeHitRadiance(values, range, [0], new Float32Array([2, 1, 0.5, 1]), 0)).toBe(0);
		const bright = new Float32Array([0, 0, 0, 0, 1e6, 4e5, 3e-3, 1, Number.NaN, 1, 1, 1]);
		expect(storeHitRadiance(values, range, [1, 2], bright, 1)).toBe(1);
		expect(range.peak).toBe(1e6);
		for (const value of values.subarray(0, 6)) expect(half(value)).toBeLessThanOrEqual(16_384);
		for (const [at, truth] of [[0, 2], [1, 1], [2, 0.5], [3, 1e6], [4, 4e5]] as const) {
			expect(Math.abs(decoded(values, range, at) - truth)).toBeLessThan(1e-3 * truth);
		}
		// Far below the new peak, a tiny value keeps only its order of magnitude.
		expect(decoded(values, range, 5)).toBeCloseTo(3e-3, 3);
		// A non-finite texel is not stored as light: the witness path takes it.
		expect([...values.subarray(6)]).toEqual([UNSHADED, UNSHADED, UNSHADED]);
	});

	it('integrates a surface brighter than every site and the sky without saturating', () => {
		// Receiver x = 0 facing +x; a wall at x = 2 that no site captures.
		const receiver = quad([0, 0, 1], [0, 0, 0], [0, 1, 0], [0, 1, 1]);
		const wall = quad([2, -1, -1], [2, -1, 2], [2, 2, 2], [2, 2, -1]);
		const snapshot: SurfaceSnapshot = {
			triangles: [...receiver, ...wall],
			provisional: 0,
			meshes: [{ index: 0, charts: receiver.map((_, triangle) => ({ triangle, side: 1 })) }],
		};
		const surface = acquireSurfaceVisibility(snapshot);
		const chart = surface.charts[0]!;
		const grid = siteGrid({ min: [0, -1, -1], max: [2, 2, 2] }, 256);
		const sites: Site[] = Array.from({ length: grid.count }, (_, index) => ({
			origin: sitePosition(grid, index),
			active: false,
			depth: new Float32Array(DIRECTION_COUNT).fill(1),
			hit: new Uint8Array(DIRECTION_COUNT),
		}));
		// About 10⁵ × the sky: its irradiance alone is far past half's 65,504.
		const L = [3e5, 1.5e5, 7.5e4];
		const count = surface.hits.length;
		const pixels = new Float32Array(4 * count);
		for (let h = 0; h < count; h++) pixels.set([...L, 1], 4 * h);
		const range: HitRange = { scale: 0, peak: 0 };
		const values = new Uint16Array(3 * count);
		storeHitRadiance(values, range, Uint32Array.from({ length: count }, (_, h) => h), pixels, 0);
		const result = integrateBounce({
			grid,
			sites,
			radiance: sites.map(() => null),
			sky: sky(1),
			surface,
			hitRadiance: { values, decode: 1 / range.scale, peak: range.peak },
		});
		expect(result.stats.shaded).toBe(result.stats.chartHits);
		expect(result.stats.peak).toBe(3e5);
		const centre = chart.offset + Math.floor(chart.height / 2) * chart.width + Math.floor(chart.width / 2);
		const words = DIRECTION_COUNT / 32;
		const expected = [0, 0, 0];
		for (const [j, { direction, omega }] of directions.entries()) {
			const cosine = dot(direction, chart.normal);
			if (cosine <= 0) continue;
			const escaped = (surface.escaped[centre * words + (j >>> 5)]! >>> (j & 31)) & 1;
			for (let c = 0; c < 3; c++) expected[c] += (escaped ? 1 : L[c]!) * cosine * omega;
		}
		const offset = 4 * (SURFACE_NORMALS * centre + 4);
		for (let c = 0; c < 3; c++) {
			const stored = half(result.surface!.values[offset + c]!);
			expect(Number.isFinite(stored) && stored < 65_504).toBe(true);
			const value = stored * result.surface!.decode;
			expect(Math.abs(value - expected[c]!)).toBeLessThan(2e-3 * expected[c]!);
		}
		expect(expected[0]).toBeGreaterThan(65_504);
	});
});

describe('LF6 capture scene', () => {
	const setup = (hidden: boolean) => {
		const scene = new Scene();
		const sun = new DirectionalLight();
		sun.castShadow = true;
		sun.shadow.autoUpdate = false;
		sun.shadow.needsUpdate = false;
		const practical = new PointLight();
		practical.castShadow = true;
		practical.shadow.normalBias = 0;
		const room = new Group();
		room.visible = !hidden;
		const mesh = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
		room.add(mesh);
		scene.add(sun, practical, room);
		const restore = beginBounceScene({
			owner: null,
			scene,
			roots: [room],
			participants: [{ mesh, variants: [new MeshBasicMaterial()] }],
			yieldChunk: async () => {},
			signal: new AbortController().signal,
			onFace: () => {},
		});
		expect(room.visible).toBe(true);
		expect(practical.shadow.normalBias).toBe(CAPTURE_NORMAL_BIAS);
		restore();
		return { sun, practical, room };
	};

	it('restores presentation hides and the display shadow offsets', () => {
		const { room, practical } = setup(true);
		expect(room.visible).toBe(false);
		expect(practical.shadow.normalBias).toBe(0);
	});

	it('redraws display shadows after every unit, whose casters were two-sided', () => {
		expect(setup(false).sun.shadow.needsUpdate).toBe(true);
	});
});
