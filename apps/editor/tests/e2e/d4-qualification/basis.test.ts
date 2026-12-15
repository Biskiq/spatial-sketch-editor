import { describe, expect, it } from 'vitest';
import { boundaryBins } from '$lib/render/diffuse/assemblies';
import { planAssemblies, bindAssemblyPlan } from '$lib/render/diffuse/assemblies';
import { buildPatchSet } from '$lib/render/diffuse/exchange';
import { buildBoundaryFactor, buildLocalBoundaryResponse, quantizeHalf } from '$lib/render/diffuse/assembly-boundary';
import { cutBoundaryColumns } from '$lib/render/diffuse/assembly-cut';
import { DEFAULT_OPTIONS } from '$lib/render/diffuse/types';
import { baseOptions, install, positions4 } from './harness';

describe('D4 boundary basis, response and cut diagnostics', () => {
	it('defines 96 equal solid-angle boundary bins on 6 faces', () => {
		const local = { min: [-0.3, -0.2, -0.15] as [number, number, number], max: [0.3, 0.2, 0.15] as [number, number, number] };
		const bins = boundaryBins(local);
		expect(bins).toHaveLength(96);
		expect(new Set(bins.map((bin) => bin.face)).size).toBe(6);
		expect(new Set(bins.map((bin) => bin.cell)).size).toBe(4);
		expect(new Set(bins.map((bin) => bin.quadrant)).size).toBe(4);
		for (const bin of bins) {
			expect(bin.omega).toBeCloseTo(Math.PI / 4, 10);
			expect(bin.area).toBeGreaterThan(0);
			expect(bin.center.every(Number.isFinite)).toBe(true);
			expect(bin.outward.every(Number.isFinite)).toBe(true);
			expect(Math.abs(Math.hypot(...bin.outward) - 1)).toBeLessThan(1e-9);
		}
		// Four direction bins share each face cell area, so the sum over all bins
		// is four times the projective area on each face.
		const total = bins.reduce((sum, bin) => sum + bin.area, 0);
		expect(total / 4).toBeCloseTo(2 * (0.6 * 0.4 + 0.6 * 0.3 + 0.4 * 0.3), 10);
		const byFace = new Map<number, number>();
		for (const bin of bins) byFace.set(bin.face, (byFace.get(bin.face) ?? 0) + bin.area);
		expect(byFace.get(0)! / 4).toBeCloseTo(0.4 * 0.3, 10);
		expect(byFace.get(2)! / 4).toBeCloseTo(0.6 * 0.3, 10);
		expect(byFace.get(4)! / 4).toBeCloseTo(0.6 * 0.4, 10);
	});

	it('qualifies positive boundary columns and exact flat cut reuse', async () => {
		const { world } = await install({ bays: positions4.map((position) => ({ position })) });
		const options = { ...DEFAULT_OPTIONS, ...baseOptions({ assemblies: 'boundary', assemblyRays: 128 }) };
		const plan = planAssemblies(world.scene, {
			mode: 'boundary',
			minInstances: options.assemblyMinInstances,
			cageMargin: options.assemblyCageMargin,
			hasInternalSource: () => false,
		});
		const { set } = buildPatchSet(world.scene, options.patch, null, world.take(), plan.localFrames);
		const bound = bindAssemblyPlan(plan, set, world.scene);
		const group = bound.groups[0]!;
		const protoPath = group.eligible[0]!;
		const occurrence = world.scene.occurrences.get(protoPath)!;
		const built = buildLocalBoundaryResponse({
			scene: world.scene,
			set,
			group,
			occurrence,
			margin: options.assemblyCageMargin,
			options,
			key: 'basis-test-response',
		});
		expect(built.ok).toBe(true);
		if (!built.ok) return;
		const response = built.response;
		expect(response.bins).toHaveLength(96);
		for (let p = 0; p < response.localPatches; p++) {
			for (let b = 0; b < 96; b++) {
				expect(response.Qin[p * 96 + b]).toBeGreaterThanOrEqual(0);
				expect(response.Qout[b * response.localPatches + p]).toBeGreaterThanOrEqual(0);
			}
		}
		for (let i = 0; i < 96 * 96; i++) {
			expect(response.T[i]).toBeGreaterThanOrEqual(0);
		}
		for (let i = 0; i < response.localPatches; i++) {
			for (let j = 0; j < response.localPatches; j++) expect(response.FII[i * response.localPatches + j]).toBeGreaterThanOrEqual(0);
		}
		for (let i = 0; i < 96; i++) expect(response.T[i * 96 + i]).toBeGreaterThanOrEqual(0);
		expect(response.conservationMean).toBeGreaterThan(0);
		expect(response.conservationMean).toBeLessThan(0.35);
		expect(response.conservationRms).toBeLessThan(0.45);
		const nL = response.localPatches;
		const rhoLocal = Float64Array.from({ length: nL * 3 }, () => 0.72);
		const factored = buildBoundaryFactor(response, rhoLocal);
		expect(factored.ok).toBe(true);
		if (!factored.ok) return;
		const factor = factored.factor;
		const table = [4, 8, 16, 32, 64].map((budget) => {
			const cut = cutBoundaryColumns({ response, factor, budget, tolerance: 0.08 });
			expect(cut.bins).toBe(96);
			expect(cut.columns).toBe(96);
			expect(cut.entriesFlat).toBeGreaterThan(0);
			expect(cut.throughEntries).toBeGreaterThan(0);
			expect(cut.throughShare).toBeGreaterThan(0);
			expect(cut.throughShare).toBeLessThanOrEqual(1);
			for (const boundValue of [...cut.rowBound, ...cut.columnBound]) {
				expect(boundValue).toBeGreaterThanOrEqual(0);
				expect(Number.isFinite(boundValue)).toBe(true);
			}
			expect(cut.rowError.every((value, c) => value <= cut.rowBound[c]! + 1e-12)).toBe(true);
			expect(cut.columnError.every((value, c) => value <= cut.columnBound[c]! + 1e-12)).toBe(true);
			return {
				budget,
				accepted: cut.accepted,
				reason: cut.reason,
				entriesFlat: cut.entriesFlat,
				entriesCut: cut.entriesCut,
				bound: Math.max(...cut.rowBound, ...cut.columnBound),
				throughShare: cut.throughShare,
			};
		});
		for (const row of table) expect(row.entriesCut).toBeLessThanOrEqual(row.entriesFlat);
		expect(table.find((row) => row.budget === 4)!.accepted).toBe(false);
		expect(table.find((row) => row.budget === 16)!.accepted).toBe(false);
		expect(table.find((row) => row.budget === 16)!.reason).toBe('D2-bound-exceeds-tolerance');
		expect(table.find((row) => row.budget === 64)!.accepted).toBe(true);
		expect(table.find((row) => row.budget === 64)!.entriesCut).toBeLessThanOrEqual(table.find((row) => row.budget === 64)!.entriesFlat);
	});

	it('quantizes finite FP16 values with bounded parity error', () => {
		for (const value of [0, 0.5, 1, -2.25, 100, 1e-5]) {
			const half = quantizeHalf(value);
			expect(Number.isFinite(half)).toBe(true);
			expect(Math.abs(half - value)).toBeLessThanOrEqual(Math.max(1e-3, Math.abs(value) * 0.01));
		}
		expect(quantizeHalf(0)).toBe(0);
	});
});
