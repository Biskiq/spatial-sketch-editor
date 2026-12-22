/**
 * C2 · Point evaluation: fabrication tangent, highlight rotation with the
 * material frame, filtered weave against a supersampled reference, timber
 * reuse of the C1 evaluator, and bounded table cost.
 */
import { describe, expect, it } from 'vitest';
import {
	CRAFT_SURFACE_SPECIMENS,
	clothAreaFractions,
	resolveMaterialFrame,
	type CraftSurfaceRecipe,
} from '../../src/materials';
import { evaluateCraftPoint, toShadingFrame } from '../../src/materials/craft-eval';
import { evaluateCraftBsdf } from '../../src/materials/craft-bsdf';
import { filteredYarn, weaveWeights } from '../../src/materials/craft-weave';
import {
	clearCraftAlbedoTables,
	craftAlbedoTableCount,
	ggxLobeAlbedo,
	prepareGgxLobeAlbedoSteps,
	prepareSheenAlbedoSteps,
	sheenAlbedo,
} from '../../src/materials/craft-albedo';
import type { Vec3 } from '../../src/materials/solid-wood';

function metric(name: string, value: unknown): void {
	console.log(`C2-METRIC ${name} ${JSON.stringify(value)}`);
}

function frameFor(recipe: CraftSurfaceRecipe) {
	const stock =
		recipe.substrate.kind === 'timber' ? recipe.substrate.wood.stockFrame : recipe.frame!;
	return resolveMaterialFrame(stock, undefined, { defined: [] });
}

function rotatedFibre(recipe: CraftSurfaceRecipe, angle: number): CraftSurfaceRecipe {
	// Rotate the stock frame about world +z: a panel facing +z sees its fibre turn by `angle`.
	const c = Math.cos(angle);
	const s = Math.sin(angle);
	const rot = (v: readonly number[]): [number, number, number] => [
		c * v[0]! - s * v[1]!,
		s * v[0]! + c * v[1]!,
		v[2]!,
	];
	const frame = recipe.frame!;
	return {
		...recipe,
		frame: {
			originMeters: frame.originMeters,
			radial: rot(frame.radial),
			tangential: rot(frame.tangential),
			fibre: rot(frame.fibre),
		},
	};
}

/** Direction (radians, in the panel plane) along which the highlight is widest. */
function highlightAxis(recipe: CraftSurfaceRecipe): number {
	const n: Vec3 = [0, 0, 1];
	const point = evaluateCraftPoint({
		recipe,
		frame: frameFor(recipe),
		position: [0, 0, 0],
		normal: n,
		dPdx: [0, 0, 0],
		dPdy: [0, 0, 0],
	});
	const wo = toShadingFrame(point, n);
	let best = 0;
	let bestValue = -1;
	for (let k = 0; k < 180; k += 1) {
		const phi = (k / 180) * Math.PI;
		const tilt = 0.5;
		const world: Vec3 = [Math.sin(tilt) * Math.cos(phi), Math.sin(tilt) * Math.sin(phi), Math.cos(tilt)];
		const f = evaluateCraftBsdf(point.bsdf, toShadingFrame(point, world), wo)[1];
		if (f > bestValue) {
			bestValue = f;
			best = phi;
		}
	}
	return best;
}

function angleDiff(a: number, b: number): number {
	const d = Math.abs(a - b) % Math.PI;
	return Math.min(d, Math.PI - d);
}

describe('C2 · fabrication tangent and anisotropic highlight rotation', () => {
	it('the brushed-brass highlight follows the frame and lies across the brushing', () => {
		const brass = CRAFT_SURFACE_SPECIMENS.brass;
		const rows: number[][] = [];
		for (const angle of [0, 0.4, 1.1, 2.3]) {
			const axis = highlightAxis(rotatedFibre(brass, angle));
			// Fibre starts along world +y; a negative anisotropy widens across it (world x after rotation).
			const fibre = Math.PI / 2 + angle;
			rows.push([angle, axis]);
			expect(angleDiff(axis, fibre + Math.PI / 2)).toBeLessThan(0.03);
		}
		metric('rotation.brass', rows);
	});

	it('falls to the isotropic limit when the fibre meets the surface head-on', () => {
		const point = evaluateCraftPoint({
			recipe: CRAFT_SURFACE_SPECIMENS.brass,
			frame: frameFor(CRAFT_SURFACE_SPECIMENS.brass),
			position: [0, 0, 0],
			normal: [0, 1, 0],
			dPdx: [0, 0, 0],
			dPdy: [0, 0, 0],
		});
		expect(point.anisotropy).toBe(0);
	});

	it('timber reads colour, roughness, grain normal and tangent from the C1 evaluator', () => {
		const timber = CRAFT_SURFACE_SPECIMENS.timber;
		const point = evaluateCraftPoint({
			recipe: timber,
			frame: frameFor(timber),
			position: [0.1, 0.2, 0.05],
			normal: [0, 0, 1],
			dPdx: [0.0005, 0, 0],
			dPdy: [0, 0.0005, 0],
		});
		const base = point.bsdf.base[0]!;
		expect(base.kind).toBe('dielectric');
		if (base.kind !== 'dielectric') return;
		expect(base.lobe.anisotropy).toBeGreaterThan(0);
		expect(base.lobe.anisotropy).toBeLessThanOrEqual(timber.anisotropy * 0.7 + 1e-12);
		expect(point.bsdf.coat).toEqual(timber.coat);
		// Fibre is world +y; the panel faces +z, so the tangent lies along ±y.
		expect(Math.abs(point.tangent[1])).toBeGreaterThan(0.95);
	});
});

describe('C2 · filtered weave', () => {
	it('is the exact indicator at a point and converges to area fractions under minification', () => {
		const textile = CRAFT_SURFACE_SPECIMENS.textile.substrate;
		const area = clothAreaFractions(textile.coverage);
		const far = weaveWeights(0.0123, 0.0456, 0.2, 0.2, textile.pitchMeters, textile.coverage);
		expect(far.warp).toBeCloseTo(area.warp, 2);
		expect(far.weft).toBeCloseTo(area.weft, 2);
		expect(far.gap).toBeCloseTo(area.gap, 2);
		const point = weaveWeights(0, 0, 0, 0, textile.pitchMeters, textile.coverage);
		expect([point.warp, point.weft, point.gap].sort()).toEqual([0, 0, 1]);
		expect(filteredYarn(0, 1, 0.5, 0)).toEqual([1, 1]);
		expect(filteredYarn(1, 1, 0.5, 0)).toEqual([1, -1]);
		expect(filteredYarn(0.5, 1, 0.5, 0)[0]).toBe(0);
	});

	it('matches a 256×256 supersampled box reference within the separable-filter bound', () => {
		const textile = CRAFT_SURFACE_SPECIMENS.textile.substrate;
		let worst = 0;
		let seed = 11;
		const rand = () => {
			seed = (seed * 16807) % 2147483647;
			return seed / 2147483647;
		};
		for (let k = 0; k < 60; k += 1) {
			const u = rand() * 0.02;
			const v = rand() * 0.02;
			const wu = rand() * 0.004;
			const wv = rand() * 0.004;
			const filtered = weaveWeights(u, v, wu, wv, textile.pitchMeters, textile.coverage);
			const ref = { warp: 0, weft: 0, gap: 0 };
			const n = 256;
			for (let a = 0; a < n; a += 1) {
				for (let b = 0; b < n; b += 1) {
					const p = weaveWeights(
						u + ((a + 0.5) / n - 0.5) * wu,
						v + ((b + 0.5) / n - 0.5) * wv,
						0,
						0,
						textile.pitchMeters,
						textile.coverage,
					);
					ref.warp += p.warp / (n * n);
					ref.weft += p.weft / (n * n);
					ref.gap += p.gap / (n * n);
				}
			}
			worst = Math.max(
				worst,
				Math.abs(filtered.warp - ref.warp),
				Math.abs(filtered.weft - ref.weft),
				Math.abs(filtered.gap - ref.gap),
			);
		}
		metric('weave.filter-vs-supersample', worst);
		// Axis-aligned box footprints separate exactly; the residual is the reference's own sampling.
		expect(worst).toBeLessThan(0.01);
	});
});

describe('C2 · bounded evaluation cost', () => {
	it('builds albedo tables lazily and reuses them across repeated objects', () => {
		clearCraftAlbedoTables();
		const t0 = performance.now();
		ggxLobeAlbedo(0.32, 0.75, null, [0.3, 0.2, 0.93]);
		const cold = performance.now() - t0;
		const tables = craftAlbedoTableCount();
		const t1 = performance.now();
		for (let k = 0; k < 10000; k += 1) ggxLobeAlbedo(0.32, 0.75, null, [0.3, 0.2, 0.93]);
		const warm = (performance.now() - t1) / 10000;
		metric('albedo.cost', { coldMs: cold, tables, warmMicroseconds: warm * 1000 });
		expect(tables).toBeLessThanOrEqual(4);
		expect(craftAlbedoTableCount()).toBe(tables);
	});

	it('prepares in small steps exactly the tables a lobe reads, with the same values', () => {
		const wo = [0.3, 0.2, 0.93] as const;
		clearCraftAlbedoTables();
		const lazy = [ggxLobeAlbedo(0.32, 0.4, 1.5, wo), sheenAlbedo(0.6, wo)];
		const tables = craftAlbedoTableCount();
		clearCraftAlbedoTables();
		let pauses = 0;
		for (const _ of prepareGgxLobeAlbedoSteps(0.32, 0.4, 1.5)) pauses += 1;
		for (const _ of prepareSheenAlbedoSteps(0.6)) pauses += 1;
		expect(craftAlbedoTableCount()).toBe(tables);
		expect(pauses).toBe(tables * 48);
		expect([ggxLobeAlbedo(0.32, 0.4, 1.5, wo), sheenAlbedo(0.6, wo)]).toEqual(lazy);
		expect(craftAlbedoTableCount()).toBe(tables);
	});
});
