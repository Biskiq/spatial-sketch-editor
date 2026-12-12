/**
 * LF6 radiance reconstruction under adversarial contrast. The LF6 specimen's
 * box room is charted by the production layout and integrated by the
 * production gather, with site captures point-sampled from an exact radiance
 * oracle. The truth integrates the same oracle over the same blocked chart
 * directions, so the difference is reconstruction error alone.
 */
import { describe, expect, it } from 'vitest';
import { BoxGeometry, DataUtils, Group, Mesh, MeshStandardMaterial } from 'three';
import type { Site } from '$lib/render/skylight/atlas';
import { integrateBounce } from '$lib/render/skylight/bounce';
import { assembleGroup, type HitRadiance, planHits, storeHitRadiance } from '$lib/render/skylight/bounce-hits';
import type { HitRange } from '$lib/render/skylight/bounce-hit-plan';
import { HIT_FACING } from '$lib/render/skylight/bounce-material';
import { directions, DIRECTION_COUNT, dot, siteGrid, sitePosition } from '$lib/render/skylight/sampling';
import { acquireSurfaceVisibility } from '$lib/render/skylight/surface-field';
import { chartNormals, chartPosition, SURFACE_NORMALS } from '$lib/render/skylight/surface-layout';
import { snapshotSurfaces } from '$lib/render/skylight/surface-meshes';
import { createSurfaceOcclusion } from '$lib/render/skylight/surface-rays';
import type { Vec3 } from '$lib/render/atmosphere/types';

type Box = { min: Vec3; max: Vec3 };
const WORDS = DIRECTION_COUNT / 32;
const half = DataUtils.fromHalfFloat;

function room(): Box[] {
	const boxes: Box[] = [];
	const box = (c: Vec3, s: Vec3) =>
		boxes.push({
			min: c.map((v, i) => v - s[i]! / 2) as unknown as Vec3,
			max: c.map((v, i) => v + s[i]! / 2) as unknown as Vec3,
		});
	box([2.5, -0.05, 2], [5.2, 0.1, 4.2]);
	box([-0.05, 1.5, 2], [0.1, 3.2, 4.2]);
	box([2.5, 1.5, -0.05], [5.2, 3.2, 0.1]);
	box([2.5, 1.5, 4.05], [5.2, 3.2, 0.1]);
	box([5.05, 1.5, 2], [0.1, 3.2, 4.2]);
	const roof = (x0: number, x1: number, za: number, zb: number) =>
		box([(x0 + x1) / 2, 3.05, (za + zb) / 2], [x1 - x0, 0.1, zb - za]);
	roof(-0.1, 5.1, -0.1, 0.8);
	roof(-0.1, 5.1, 2.0, 4.1);
	roof(-0.1, 0.9, 0.8, 2.0);
	roof(2.1, 5.1, 0.8, 2.0);
	box([1.0, 0.45, 1.2], [0.8, 0.9, 0.4]);
	return boxes;
}

/** Outgoing radiance of the room point `p` on the side `facing` looks into. */
type Oracle = (p: Vec3, facing: Vec3) => readonly [number, number, number];
const inside = ([x, y, z]: Vec3) => x > 0 && x < 5 && y > 0 && y < 3 && z > 0 && z < 4;

const ORACLES: Record<string, Oracle> = {
	/** A sunlit floor patch 100× the surrounding grey. */
	'sun patch': (p, f) => {
		const towardRoom = inside([p[0] + 0.01 * f[0], p[1] + 0.01 * f[1], p[2] + 0.01 * f[2]]);
		if (!towardRoom) return [400, 400, 400];
		if (f[1] > 0.9 && p[1] < 0.01 && p[0] > 0.9 && p[0] < 2.1 && p[2] > 1.8 && p[2] < 3.0)
			return [1500, 1500, 1500];
		return [15, 15, 15];
	},
	/** A red north wall, and the plinth's north face 1 m from it, which no
	 * lattice site sees, blue: captures cannot tell it from grey. */
	'hidden plinth face': (p, f) => {
		const towardRoom = inside([p[0] + 0.01 * f[0], p[1] + 0.01 * f[1], p[2] + 0.01 * f[2]]);
		if (!towardRoom) return [400, 400, 400];
		if (f[2] > 0.9 && Math.abs(p[2]) < 0.01) return [60, 3, 3];
		if (f[2] < -0.9 && Math.abs(p[2] - 1) < 0.01 && p[0] > 0.6 && p[0] < 1.4 && p[1] < 0.9)
			return [3, 3, 60];
		return [10, 10, 10];
	},
	/** Red and green halves of the north wall at one depth and facing. */
	'coplanar colour split': (p, f) => {
		const towardRoom = inside([p[0] + 0.01 * f[0], p[1] + 0.01 * f[1], p[2] + 0.01 * f[2]]);
		if (!towardRoom) return [400, 400, 400];
		if (f[2] > 0.9 && Math.abs(p[2]) < 0.01) return p[0] < 2.5 ? [60, 3, 3] : [3, 60, 3];
		return [10, 10, 10];
	},
};

async function specimen() {
	const boxes = room();
	const group = new Group();
	const material = new MeshStandardMaterial();
	for (const { min, max } of boxes) {
		const mesh = new Mesh(new BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2]), material);
		mesh.position.set((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
		group.add(mesh);
	}
	const snapshot = (await snapshotSurfaces([group], new AbortController().signal))!;
	const { objects: _objects, sources, ...traced } = snapshot;
	const surface = acquireSurfaceVisibility(traced);
	const { closest } = createSurfaceOcclusion(snapshot.triangles);
	const grid = siteGrid({ min: [-0.1, -0.1, -0.1], max: [5.1, 3.1, 4.1] });
	const solid = (p: Vec3) =>
		boxes.some(({ min, max }) => p.every((v, i) => v > min[i]! - 0.05 && v < max[i]! + 0.05));
	return { surface, closest, grid, solid, sources, triangles: snapshot.triangles };
}

type World = Awaited<ReturnType<typeof specimen>>;

/** Production hit planning and primitive reconstruction, with the oracle
 * standing in for the GPU lobe at each reconstructed hit point. */
async function shadeAtHits(world: World, oracle: Oracle): Promise<HitRadiance> {
	const input = {
		visibility: world.surface,
		sources: world.sources,
		triangles: world.triangles,
		variant: (mesh: Mesh) => mesh.material as MeshStandardMaterial,
		range: () => [0, 0, 0] as const,
	};
	const plan = await planHits(input, new AbortController().signal, async () => {});
	const range: HitRange = { scale: 0, peak: 0 };
	for (const [group, [from, to]] of plan.spans.entries()) {
		const unit = assembleGroup(plan, input, group, from, to, 0, true);
		const position = unit.arrays.position!;
		const facing = unit.arrays[HIT_FACING]!;
		for (let k = 0; k < unit.count; k++) {
			const h = plan.order[from + k]!;
			const p: Vec3 = [position[3 * k]!, position[3 * k + 1]!, position[3 * k + 2]!];
			const n: Vec3 = [facing[3 * k]!, facing[3 * k + 1]!, facing[3 * k + 2]!];
			// A back-face arrival sees the inside of a solid: no reflected light.
			const L = world.surface.hits[h]! > 0 ? oracle(p, n) : [0, 0, 0];
			storeHitRadiance(plan.radiance, range, [h], new Float32Array([...L, 1]), 0);
		}
	}
	return { values: plan.radiance, decode: range.scale > 0 ? 1 / range.scale : 1, peak: range.peak };
}

function measure(world: World, oracle: Oracle, hitRadiance?: HitRadiance) {
	const { surface, closest, grid, solid } = world;
	const facing: [number, number, number] = [0, 0, 0];
	const sites: Site[] = [];
	const radiance: (Float32Array | null)[] = [];
	for (let index = 0; index < grid.count; index++) {
		const origin = sitePosition(grid, index);
		const active = !solid(origin);
		const depth = new Float32Array(DIRECTION_COUNT).fill(1);
		const hit = new Uint8Array(DIRECTION_COUNT);
		const captured = new Float32Array(3 * DIRECTION_COUNT);
		if (active) {
			for (const [j, { direction }] of directions.entries()) {
				const t = closest(origin, direction, direction.map((v) => 1 / v) as unknown as Vec3, facing);
				if (t === 0) continue;
				depth[j] = Math.abs(t) / grid.far;
				hit[j] = t > 0 ? 1 : 2;
				const point = origin.map((v, i) => v + Math.abs(t) * direction[i]!) as unknown as Vec3;
				if (t > 0) captured.set(oracle(point, facing), 3 * j);
			}
		}
		sites.push({ origin, active, depth, hit });
		radiance.push(active ? captured : null);
	}
	const sky = {
		field: {
			layout: 'e1-horizon/1' as const,
			width: 2,
			height: 2,
			observerHeightMeters: 0,
			frame: { up: [0, 1, 0], east: [1, 0, 0], north: [0, 0, -1] } as const,
			profileKey: '',
			sourcesKey: '',
			recipeKey: '',
			data: new Float32Array(12),
		},
	};
	const result = integrateBounce({ grid, sites, radiance, sky, surface, hitRadiance });
	const rows: { truth: number[]; error: number[] }[] = [];
	for (const chart of surface.charts) {
		if (chart.cuts === null) continue;
		const normals = chartNormals(chart);
		const centre = normals.findIndex((n) => dot(n, chart.normal) > 0.9999);
		for (let y = 0; y < chart.height; y++) {
			for (let x = 0; x < chart.width; x++) {
				const origin = chartPosition(chart, x, y);
				if (!inside(origin)) continue;
				const sample = chart.offset + y * chart.width + x;
				let cursor = surface.hitOffsets[sample]!;
				const truth = [0, 0, 0];
				let front = 0;
				for (const [j, { direction, omega }] of directions.entries()) {
					if (dot(chart.normal, direction) <= 0) continue;
					if ((surface.escaped[sample * WORDS + (j >>> 5)]! >>> (j & 31)) & 1) continue;
					const signed = surface.hits[cursor]!;
					const f = 3 * cursor++;
					const n: Vec3 = [surface.facings[f]! / 127, surface.facings[f + 1]! / 127, surface.facings[f + 2]! / 127];
					const p = origin.map((v, i) => v + Math.abs(signed) * direction[i]!) as unknown as Vec3;
					if (signed > 0) front++;
					const L = signed > 0 ? oracle(p, n) : [0, 0, 0];
					const w = Math.max(0, dot(normals[centre]!, direction)) * omega;
					for (let c = 0; c < 3; c++) truth[c]! += L[c]! * w;
				}
				const offset = 4 * (SURFACE_NORMALS * sample + centre);
				const values = result.surface!.values;
				const error = [0, 1, 2].map(
					(c) => half(values[offset + c]!) * result.surface!.decode - truth[c]!,
				);
				// A sample buried under the plinth sees only back faces; it never shows.
				if (front > 0) rows.push({ truth, error });
			}
		}
	}
	const mean = (v: readonly number[]) => (v[0]! + v[1]! + v[2]!) / 3;
	const brightest = Math.max(...rows.map(({ truth }) => mean(truth)));
	const lit = rows.filter(({ truth }) => mean(truth) > 0.05 * brightest);
	const quantiles = (list: number[]) => {
		const sorted = [...list].sort((a, b) => a - b);
		const at = (q: number) => sorted[Math.floor(q * (sorted.length - 1))]!;
		return { p50: at(0.5), p95: at(0.95), max: at(1) };
	};
	const chroma = lit.filter(({ truth }) => truth[0]! > 0 && truth[1]! > 0);
	return {
		samples: rows.length,
		shadedShare: result.stats.shaded / result.stats.chartHits,
		filledShare: result.stats.filled / result.stats.chartHits,
		ofBrightest: quantiles(rows.map(({ error }) => Math.abs(mean(error)) / brightest)),
		relative: quantiles(lit.map(({ truth, error }) => Math.abs(mean(error)) / mean(truth))),
		colour: quantiles(
			chroma.map(
				({ truth, error }) =>
					Math.abs(
						(truth[0]! + error[0]!) / (truth[1]! + error[1]!) / (truth[0]! / truth[1]!) - 1,
					),
			),
		),
		bias:
			rows.reduce((sum, { error }) => sum + mean(error), 0) /
			rows.reduce((sum, { truth }) => sum + mean(truth), 0),
	};
}

/**
 * Site-witness reconstruction alone: what remains for a hit no primitive can
 * shade. Oracle substitution traced its error to both halves: exact fills
 * clear the unseen plinth face (max 15% → 3.7% of brightest), exact
 * witnesses clear the sun-patch tail (relative p95 14.7% → 1.4%).
 */
/**
 * Measured limits with margin. The committed depth-and-facing witness read
 * the colour split at p95 8.0% / max 32% of the brightest sample and p95 14.5%
 * relative; the plane-identity witness reads 1.1% / 15% and 1.9%. What
 * remains is site resolution at the patch and split edges (5.6° texels from a
 * 2 m lattice) and surface no site sees, which takes the sample's mean.
 */
const LIMITS: Record<string, { p95: number; max: number; relative: number; colour: number }> = {
	'sun patch': { p95: 0.04, max: 0.18, relative: 0.16, colour: 0 },
	'coplanar colour split': { p95: 0.015, max: 0.18, relative: 0.03, colour: 0.08 },
	'hidden plinth face': { p95: 0.02, max: 0.12, relative: 0.04, colour: 0.04 },
};

/** Shading at the hit: the remaining error is half-float storage. */
const SHADED = { p95: 0.001, max: 0.003, relative: 0.002, colour: 0.002 };

describe('LF6 reconstruction under adversarial contrast', () => {
	it.each(Object.keys(ORACLES))('%s, shaded at each hit', async (name) => {
		const world = await specimen();
		const report = measure(world, ORACLES[name]!, await shadeAtHits(world, ORACLES[name]!));
		expect(report.samples).toBeGreaterThan(1000);
		expect(report.shadedShare).toBe(1);
		expect(report.ofBrightest.p95).toBeLessThan(SHADED.p95);
		expect(report.ofBrightest.max).toBeLessThan(SHADED.max);
		expect(report.relative.p95).toBeLessThan(SHADED.relative);
		expect(report.colour.p95).toBeLessThanOrEqual(SHADED.colour);
		expect(Math.abs(report.bias)).toBeLessThan(0.001);
	}, 120_000);

	it.each(Object.keys(ORACLES))('%s, witness reconstruction', async (name) => {
		const report = measure(await specimen(), ORACLES[name]!);
		const limit = LIMITS[name]!;
		expect(report.samples).toBeGreaterThan(1000);
		expect(report.ofBrightest.p95).toBeLessThan(limit.p95);
		expect(report.ofBrightest.max).toBeLessThan(limit.max);
		expect(report.relative.p95).toBeLessThan(limit.relative);
		expect(report.colour.p95).toBeLessThanOrEqual(limit.colour);
		expect(Math.abs(report.bias)).toBeLessThan(0.01);
	}, 120_000);
});
