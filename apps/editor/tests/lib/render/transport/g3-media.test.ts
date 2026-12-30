/**
 * G3 media, furnace, refusal and producer-exclusivity witnesses through the
 * production chain (capture → install with solid admission → integrator).
 *
 * A lossless closed dielectric in a uniform sky is a white furnace: every
 * camera ray must return exactly L whatever chain of Fresnel splits, total
 * internal reflections, nested boundaries and concave re-entries it takes.
 * Any leak, stack error, wrong η² factor or PDF mismatch moves the mean.
 */
import { describe, expect, it } from 'vitest';
import {
	BoxGeometry,
	BufferGeometry,
	CylinderGeometry,
	Float32BufferAttribute,
	MeshStandardMaterial,
	PlaneGeometry,
	TorusGeometry,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ggxAlpha, ggxD, ggxG2, type OpticalSolidRecipe } from '@portfolio/project-model/materials';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import type { DiffuseLight } from '$lib/render/diffuse/types';
import type { SurfaceShading } from '$lib/render/optics/types';
import { queryOpticalScene } from '$lib/render/optics/query';
import { sampleSolidExitTable } from '$lib/render/optics/solid-exit-table';
import { mediumStackAt } from '$lib/render/transport/path';
import { sampleWavelength } from '$lib/render/transport/spectrum';
import { uniformSky } from '../diffuse/fixtures';
import { context, estimate, glass, panel, world, type Vec3 } from './fixtures';

const L = 3;
const sky = uniformSky(L);

/** A closed glass shell with an inward-facing cavity: one occurrence, two shells. */
function cavityBox(outer: number, inner: number) {
	const a = new BoxGeometry(outer, outer, outer).toNonIndexed();
	const b = new BoxGeometry(inner, inner, inner).toNonIndexed();
	const p = b.getAttribute('position');
	const flipped = new Float32Array(p.count * 3);
	for (let t = 0; t < p.count; t += 3)
		for (const [to, from] of [
			[0, 0],
			[1, 2],
			[2, 1],
		] as const)
			for (let k = 0; k < 3; k++) flipped[3 * (t + to) + k] = p.getComponent(t + from, k);
	const inv = new BufferGeometry();
	inv.setAttribute('position', new Float32BufferAttribute(flipped, 3));
	const outerOnly = new BufferGeometry();
	outerOnly.setAttribute('position', a.getAttribute('position'));
	return mergeGeometries([outerOnly, inv])!;
}

/** Flat shading normals: a prism's faces are planes, not a smoothed cylinder. */
function flat(geometry: BufferGeometry) {
	const g = geometry.toNonIndexed();
	g.deleteAttribute('normal');
	g.computeVertexNormals();
	return g;
}

function furnace(mean: number[], sigma: number[], tolerance = 0.004) {
	for (let c = 0; c < 3; c++)
		expect(Math.abs(mean[c]! - L)).toBeLessThan(4 * sigma[c]! + tolerance * L);
}

const views: [Vec3, Vec3][] = [
	[[0, 0, 4], [0, 0, -1]],
	[[3, 1.5, 3], [-0.6, -0.3, -0.6]],
	[[0.3, 4, 0.2], [-0.05, -1, -0.04]],
];
const unit = (v: Vec3): Vec3 => {
	const l = Math.hypot(...v);
	return [v[0] / l, v[1] / l, v[2] / l];
};

describe('G3 white furnace through closed glass', () => {
	it('a smooth box returns L from every view (no leak, no η² loss)', async () => {
		const { scene } = await world([
			{ geometry: new BoxGeometry(2, 1, 1.5), material: createOpticalSolidMaterial(glass()), at: [0, 0, 0] },
		]);
		for (const [o, d] of views) {
			const ctx = context(scene, [], new Map(), { sky });
			const { mean, sigma } = estimate(ctx, o, unit(d), 6000);
			furnace(mean, sigma);
			expect(ctx.stats.stackMismatch + ctx.stats.shadingLeak + ctx.stats.stackOverflow).toBe(0);
		}
	});

	it('a nested air pocket (one occurrence, inverted inner shell) returns L', async () => {
		const { scene, installed } = await world([
			{ geometry: cavityBox(2, 1), material: createOpticalSolidMaterial(glass()), at: [0, 0, 0] },
		]);
		const admission = installed.status === 'installed' ? installed.solids : [];
		expect(admission.map(([, a]) => a.status === 'qualified' && a.components)).toEqual([2]);
		for (const [o, d] of views) {
			const ctx = context(scene, [], new Map(), { sky });
			furnace(...(Object.values(estimate(ctx, o, unit(d), 6000)) as [number[], number[]]));
		}
		// A camera inside the pocket is in air; inside the wall it is in glass.
		const ctx = context(scene, [], new Map(), { sky });
		expect(mediumStackAt(ctx, [0.1, 0.05, 0])).toEqual([]);
		expect(mediumStackAt(ctx, [0.8, 0.05, 0])).toHaveLength(1);
		const inPocket = estimate(ctx, [0.1, 0.05, 0], unit([0.3, 0.2, -1]), 6000);
		furnace(inPocket.mean, inPocket.sigma);
	});

	it('a solid nested inside another (water in glass) stacks media and returns L', async () => {
		const water = glass({ refraction: { kind: 'constant', ior: 1.333 } });
		const { scene } = await world([
			{ geometry: new BoxGeometry(2, 2, 2), material: createOpticalSolidMaterial(glass()), at: [0, 0, 0] },
			{ geometry: new BoxGeometry(1, 1, 1), material: createOpticalSolidMaterial(water), at: [0, 0, 0] },
		]);
		const ctx = context(scene, [], new Map(), { sky });
		const inner = mediumStackAt(ctx, [0.1, 0.1, 0.1]);
		expect(inner !== 'uncertain' && inner.map((e) => e.medium.refraction)).toEqual([
			{ kind: 'constant', ior: 1.5 },
			{ kind: 'constant', ior: 1.333 },
		]);
		for (const [o, d] of views) {
			const c = context(scene, [], new Map(), { sky });
			const { mean, sigma } = estimate(c, o, unit(d), 6000);
			furnace(mean, sigma);
			expect(c.stats.stackMismatch).toBe(0);
		}
	});

	it('concave closed glass (torus) returns L, re-entries included', async () => {
		const { scene, installed } = await world([
			{
				geometry: new TorusGeometry(1, 0.45, 24, 48),
				material: createOpticalSolidMaterial(glass()),
				at: [0, 0, 0],
			},
		]);
		const admission = installed.status === 'installed' ? installed.solids : [];
		expect(admission.map(([, a]) => (a.status === 'qualified' ? a.status : a.reason))).toEqual(['qualified']);
		// Through the tube twice (the ray re-enters across the hole).
		const ctx = context(scene, [], new Map(), { sky });
		// Off the u = 0 vertex ring, so the ray does not run along triangle edges.
		const { mean, sigma } = estimate(ctx, [-3, 0.037, 0.11], [1, 0, 0], 6000);
		furnace(mean, sigma, 0.01);
		expect(ctx.stats.stackMismatch + ctx.stats.shadingLeak).toBe(0);
	});

	it('rough glass stays at or below L by the single-scattering microfacet loss only', async () => {
		const { scene } = await world([
			{
				geometry: new BoxGeometry(2, 1, 1.5),
				material: createOpticalSolidMaterial(glass({ roughness: 0.3 })),
				at: [0, 0, 0],
			},
		]);
		const ctx = context(scene, [], new Map(), { sky });
		const { mean, sigma } = estimate(ctx, [0, 0, 4], [0, 0, -1], 8000);
		expect(mean[0]!).toBeLessThan(L + 4 * sigma[0]!);
		expect(mean[0]!).toBeGreaterThan(0.85 * L);
	});
});

describe('G3 navigation exit table from the admitted scene', () => {
	it('prepares a reusable object-local table from the captured mesh', async () => {
		const { scene, installed } = await world([
			{
				geometry: new BoxGeometry(2, 1, 1.5),
				material: createOpticalSolidMaterial(glass()),
				at: [0, 0, 0],
			},
		]);
		const admission =
			installed.status === 'installed'
				? installed.solids.find(([, entry]) => entry.status === 'qualified')?.[1]
				: undefined;
		expect(admission?.status).toBe('qualified');
		if (admission?.status !== 'qualified') return;
		const table = scene.solidExitTable(admission.mesh, admission.medium, admission.materialIndices);
		expect(table).not.toBeNull();
		expect(table!.key).toBe(
			`${admission.mesh}|${[...admission.materialIndices].sort((a, b) => a - b).join(',')}|${admission.medium.key}`,
		);
		expect(table!.patchCount).toBeGreaterThan(0);
		expect(table!.patchCount).toBeLessThanOrEqual(384);
		// Outward-facing direction bins are not internal rays; the inward
		// hemisphere is the one the raster material queries.
		expect(table!.stats.invalidCells).toBeLessThan(table!.patchCount * table!.directionCount);
		expect(table!.lookup.length).toBe(6 * table!.patchRes ** 2);
		expect(table!.table.length).toBe(
			table!.patchCount * 5 * (table!.directionCount + 1) * 4,
		);
		expect(table!.patchReps.length).toBe(table!.patchCount * 3);
		const sampled = sampleSolidExitTable(table!, [0, 0, 0.75], [0, 0, 1], [0, 0, -1]);
		expect(sampled.valid).toBe(true);
		expect(sampled.offset[2]).toBeCloseTo(-1.5, 3);
		expect(sampled.distance).toBeCloseTo(1.5, 3);
		expect(table!.labels).toContain('solid-navigation-table');
		expect(table!.patchCount).toBeLessThanOrEqual(384);
	});
});

describe('G3 absorption against measured path length', () => {
	it('equal front depth, different thickness: Beer follows the traversed chord', async () => {
		const T = 0.3;
		const make = async (d: number) =>
			world([
				{
					geometry: new BoxGeometry(6, 6, d),
					material: createOpticalSolidMaterial(glass({ transmittance: [T, T, T], refraction: { kind: 'constant', ior: 1 } })),
					// The front face sits at z = 0 for both thicknesses.
					at: [0, 0, -d / 2],
				},
			]);
		const read = async (d: number) => {
			const { scene } = await make(d);
			const ctx = context(scene, [], new Map(), { sky });
			return estimate(ctx, [0, 0, 2], [0, 0, -1], 200).mean[0]!;
		};
		// A matched index (n = 1) is a straight-through delta: exactly L·T^d.
		for (const d of [0.1, 0.4, 1.2]) expect(Math.abs((await read(d)) - L * T ** d)).toBeLessThan(1e-6 * L);
	});
});

describe('G3 dispersion through a prism', () => {
	/** Independent 2D vector Snell in double precision. */
	function refract(d: [number, number], n: [number, number], eta: number): [number, number] {
		const cosi = -(d[0] * n[0] + d[1] * n[1]);
		const k = 1 - eta * eta * (1 - cosi * cosi);
		const c = eta * cosi - Math.sqrt(k);
		return [eta * d[0] + c * n[0], eta * d[1] + c * n[1]];
	}

	it('deviates blue more than red, landing each band on its own strip', async () => {
		const a = 1.5;
		const b = 0.01;
		const index = (nm: number) => a + b / (nm / 1000) ** 2;
		const { scene } = await world([
			{
				// Equilateral prism along y: vertices (x, z) = (0, 1), (±0.866, −0.5).
				geometry: flat(new CylinderGeometry(1, 1, 6, 3)),
				material: createOpticalSolidMaterial(glass({ refraction: { kind: 'cauchy', a, b, unit: 'micrometre' } })),
				at: [0, 0, 0],
			},
		]);
		const z0 = 0.1;
		const s3 = Math.sqrt(3);
		const nl: [number, number] = [-s3 / 2, 0.5];
		const nr: [number, number] = [s3 / 2, 0.5];
		const X = 8;
		// Incidence ≈ 50° on the left face (an equilateral prism TIRs at 30°).
		const tilt = (20 * Math.PI) / 180;
		const d0: [number, number] = [Math.cos(tilt), Math.sin(tilt)];
		const entry: [number, number] = [(0.5 * (z0 - 1)) / (s3 / 2), z0];
		const landing = (nm: number) => {
			const n = index(nm);
			// Entry on the left face (through (0,1) with normal nl): x where it meets z = z0.
			const xin = (0.5 * (z0 - 1)) / (s3 / 2); // nl·(p − (0,1)) = 0
			const t1 = refract(d0, nl, 1 / n);
			// Exit on the right face: nr·(p − (0,1)) = 0.
			const s = -(nr[0] * xin + nr[1] * (z0 - 1)) / (nr[0] * t1[0] + nr[1] * t1[1]);
			const p: [number, number] = [xin + s * t1[0], z0 + s * t1[1]];
			const t2 = refract(t1, [-nr[0], -nr[1]], n);
			return p[1] + ((X - p[0]) * t2[1]) / t2[0];
		};
		const blue = landing(450);
		const red = landing(650);
		expect(blue).toBeLessThan(red - 0.05); // blue bends further toward the base
		expect(Number.isFinite(blue) && Number.isFinite(red)).toBe(true);
		const strip = (z: number, key: string): Extract<DiffuseLight, { kind: 'rect' }> => ({
			kind: 'rect',
			key,
			emitter: { kind: 'rect', center: [X, 0, z], u: [0, 0, 0.01], v: [0, 3, 0] },
			radiance: [1, 1, 1],
			shadow: true,
		});
		const read = (z: number, key: string) => {
			const ctx = context(scene, [strip(z, key)]);
			const r = estimate(
				ctx,
				[entry[0] - 3 * d0[0], 0, entry[1] - 3 * d0[1]],
				[d0[0], 0, d0[1]],
				20_000,
			);
			expect(ctx.stats.spectral).toBe(20_000);
			return r.mean;
		};
		const atBlue = read(blue, 'blue');
		const atRed = read(red, 'red');
		expect(atBlue[2]!).toBeGreaterThan(2 * atBlue[0]!);
		expect(atRed[0]!).toBeGreaterThan(2 * atRed[2]!);
	});
	it('cannot be seen after a dull reflection: such a path keeps its colours, and the light is the same', async () => {
		/** What a dull metal shows of a lamp behind a block of glass. */
		const shown = async (roughness: number, refraction: OpticalSolidRecipe['refraction']) => {
			const metal = new MeshStandardMaterial();
			const { scene } = await world([
				{ geometry: new PlaneGeometry(6, 6), material: metal, at: [0, 0, 0] },
				{
					geometry: new BoxGeometry(3, 3, 0.5),
					material: createOpticalSolidMaterial(glass({ refraction })),
					at: [1.5, 0, 1],
				},
			]);
			const shading = new Map([
				[metal.uuid, { rho: [0, 0, 0], f0: [0.9, 0.9, 0.9], roughness, metalness: 1, emission: [0, 0, 0], labels: [] } as SurfaceShading],
			]);
			// The lamp faces down, onto the glass.
			const lamp = {
				...panel(2, [1, 1, 1]),
				emitter: { kind: 'rect' as const, center: [1.5, 0, 2] as Vec3, u: [1, 0, 0] as Vec3, v: [0, -1, 0] as Vec3 },
			} as DiffuseLight;
			const ctx = context(scene, [lamp], shading);
			const direction: [number, number, number] = [Math.SQRT1_2, 0, -Math.SQRT1_2];
			return { ...estimate(ctx, [-0.5, 0, 0.5], direction, 40_000), split: ctx.stats.spectral };
		};
		const cauchy = { kind: 'cauchy', a: 1.6, b: 0.012, unit: 'micrometre' } as const;
		const dull = await shown(0.6, cauchy);
		expect(dull.mean[0]).toBeGreaterThan(0.01);
		expect(dull.split).toBe(0);
		expect(dull.mean[1]).toBeCloseTo(dull.mean[0]!, 12);
		expect(dull.mean[2]).toBeCloseTo(dull.mean[0]!, 12);
		const plain = await shown(0.6, { kind: 'constant', ior: 1.6 + 0.012 / 0.5893 ** 2 });
		expect(Math.abs(dull.mean[1]! - plain.mean[1]!)).toBeLessThan(
			4 * Math.hypot(dull.sigma[1]!, plain.sigma[1]!),
		);
		// A sharper reflection still shows the split.
		expect((await shown(0.3, cauchy)).split).toBeGreaterThan(0);
	});
	it('stratifies every progressive prefix of a pixel’s wavelengths', () => {
		// A pass of 2ᵏ samples covers the spectrum, whatever the final count: a
		// stratum-of-the-final-count scheme left early passes in the blue only.
		for (const rotation of [0, 0.37, 0.999]) {
			for (const k of [0, 2, 4, 6]) {
				const n = 2 ** k;
				const bins = new Set<number>();
				for (let i = 0; i < n; i++)
					bins.add(Math.floor(((sampleWavelength(rotation, i) - 380) / 400) * n));
				expect(bins.size).toBe(n);
			}
		}
	});
});

describe('G3 refusals', () => {
	it('an unclosed import is refused with its reason and every hit is uncertain', async () => {
		const box = new BoxGeometry(1, 1, 1);
		box.setIndex(Array.from(box.getIndex()!.array).slice(0, 30)); // drop one face
		const { scene, installed } = await world([
			{ geometry: box, material: createOpticalSolidMaterial(glass()), at: [0, 0, 0] },
		]);
		const admission = installed.status === 'installed' ? installed.solids : [];
		expect(admission.map(([, a]) => a.status === 'refused' && a.reason)).toEqual(['solid-open']);
		const hit = queryOpticalScene(scene, {
			kind: 'nearest',
			ray: { origin: [0, 0, 3], direction: [0, 0, -1], mip: 0 },
		});
		expect(hit.status === 'uncertain' && hit.reason).toBe('solid-open');
	});

	it('a straight shadow segment through an admitted solid is refused, not attenuated', async () => {
		const { scene } = await world([
			{ geometry: new BoxGeometry(1, 1, 1), material: createOpticalSolidMaterial(glass()), at: [0, 0, 0] },
		]);
		const segment = queryOpticalScene(scene, {
			kind: 'segment',
			start: [0, 0, 3],
			end: [0, 0, -3],
			mip: 0,
			blockBackfaces: true,
		});
		expect(segment.status === 'uncertain' && segment.reason).toBe('refracted-path-required');
		const incident = queryOpticalScene(scene, {
			kind: 'incident',
			ray: { origin: [0, 0, 3], direction: [0, 0, -1], mip: 0, blockBackfaces: true },
		});
		expect(incident.status === 'uncertain' && incident.reason).toBe('refracted-path-required');
	});
});

describe('G3 opaque transport', () => {
	const opaque = (over: Partial<SurfaceShading>): SurfaceShading => ({
		rho: [0, 0, 0],
		f0: [0, 0, 0],
		roughness: 1,
		metalness: 0,
		emission: [0, 0, 0],
		labels: [],
		...over,
	});

	it('a Lambert plane in a uniform sky reads ρL (sky NEE + BSDF MIS)', async () => {
		const m = new MeshStandardMaterial();
		const { scene } = await world([{ geometry: new BoxGeometry(50, 50, 1), material: m, at: [0, 0, -0.5] }]);
		const ctx = context(scene, [], new Map([[m.uuid, opaque({ rho: [0.8, 0.5, 0.2] })]]), { sky });
		const { mean, sigma } = estimate(ctx, [0, 0, 2], unit([0.3, 0, -1]), 20_000);
		[0.8, 0.5, 0.2].forEach((r, c) => expect(Math.abs(mean[c]! - r * L)).toBeLessThan(4 * sigma[c]! + 0.01 * r * L));
	});

	it('a rough off-camera metal integrates the GGX lobe against quadrature', async () => {
		const m = new MeshStandardMaterial();
		const shading = opaque({ f0: [0.9, 0.9, 0.9], roughness: 0.4, metalness: 1 });
		const { scene } = await world([{ geometry: new BoxGeometry(50, 50, 1), material: m, at: [0, 0, -0.5] }]);
		const ctx = context(scene, [], new Map([[m.uuid, shading]]), { sky });
		const theta = 0.7;
		const { mean, sigma } = estimate(ctx, [0, 0, 2], [Math.sin(theta), 0, -Math.cos(theta)], 40_000);
		// Independent midpoint quadrature of f·cos over the upper hemisphere.
		const alpha = ggxAlpha(0.4, 0);
		const wo: Vec3 = [-Math.sin(theta), 0, Math.cos(theta)];
		let E = 0;
		const N = 400;
		for (let i = 0; i < N; i++) {
			const ct = (i + 0.5) / N;
			const st = Math.sqrt(1 - ct * ct);
			for (let j = 0; j < 2 * N; j++) {
				const ph = ((j + 0.5) / (2 * N)) * 2 * Math.PI;
				const wi: Vec3 = [st * Math.cos(ph), st * Math.sin(ph), ct];
				const h0 = [wo[0] + wi[0], wo[1] + wi[1], wo[2] + wi[2]];
				const hl = Math.hypot(...h0);
				const h: Vec3 = [h0[0]! / hl, h0[1]! / hl, h0[2]! / hl];
				const F = 0.9 + 0.1 * (1 - (wo[0] * h[0] + wo[2] * h[2])) ** 5;
				const f = (F * ggxD(h, alpha) * ggxG2(wi, wo, alpha)) / (4 * wo[2] * wi[2]);
				E += f * ct * (1 / N) * ((2 * Math.PI) / (2 * N));
			}
		}
		expect(E).toBeGreaterThan(0.5);
		expect(Math.abs(mean[0]! - E * L)).toBeLessThan(4 * sigma[0]! + 0.005 * L);
	});

	it('a continuation closes on D1 exactly once (no NEE or bounce on top)', async () => {
		const mirror = new MeshStandardMaterial();
		const wall = new MeshStandardMaterial();
		const { scene } = await world([
			{ geometry: new BoxGeometry(50, 50, 1), material: mirror, at: [0, 0, -0.5] },
			{ geometry: new BoxGeometry(1, 50, 50), material: wall, at: [6, 0, 0] },
		]);
		const B = [0.7, 0.4, 0.1] as Vec3;
		const shading = new Map([
			[mirror.uuid, opaque({ f0: [1, 1, 1], roughness: 0, metalness: 1 })],
			[wall.uuid, opaque({ rho: [0.5, 0.5, 0.5] })],
		]);
		// A bright source lighting the wall directly: D1 owns that light there.
		const lamp: DiffuseLight = {
			kind: 'rect',
			key: 'lamp',
			emitter: { kind: 'rect', center: [3, 0, 4], u: [0, 1, 0], v: [1, 0, 0] },
			radiance: [100, 100, 100],
			shadow: true,
		};
		const ctx = context(scene, [lamp], shading, {
			closure: { radiance: () => [...B], patches: 1 },
		});
		const { mean } = estimate(ctx, [0, 0, 2], unit([1, 0, -1]), 500);
		// f0 = 1 metal: Schlick is 1 at every angle, so the pixel is B exactly,
		// plus the mirror's own NEE toward the lamp (a near-delta lobe: ~0).
		for (let c = 0; c < 3; c++) expect(mean[c]!).toBeCloseTo(B[c]!, 2);
		expect(ctx.stats.closures).toBe(500);
		expect(ctx.stats.tracedIndirect).toBe(0);
	});
});
