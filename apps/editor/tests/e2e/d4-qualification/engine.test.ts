import { describe, expect, it } from 'vitest';
import { DiffuseEngine, type DiffuseResult } from '$lib/render/diffuse/engine';
import type { Receiver, Rgb } from '$lib/render/diffuse/types';
import { DEFAULT_OPTIONS } from '$lib/render/diffuse/types';
import { PRODUCTION_DIFFUSE_OPTIONS } from '$lib/render/skylight/bounce-d1';
import type { BayWorldOptions } from './fixtures';
import {
	baseOptions,
	bayMean,
	bayPaths,
	install,
	relativePatchDifference,
	relativeReceiverDifference,
	receiverTotal,
	run,
	runInstalled,
	positions4,
} from './harness';

const receiptReceivers: Receiver[] = [
	{ position: [1.65, 0.01, 3.1], normal: [0, 1, 0] },
	{ position: [3.3, 1.2, 1.5], normal: [-1, 0, 0] },
];

type Witness = {
	name: string;
	spec: BayWorldOptions;
	promoted: number;
	groups?: number;
	excludedReason?: string;
	responseMisses: number;
	factorMisses?: number;
};

const witnesses: Witness[] = [
	{ name: 'basic', spec: { bays: positions4.map((position) => ({ position })) }, promoted: 4, responseMisses: 1, factorMisses: 1 },
	{
		name: 'colours',
		spec: {
			bays: positions4.map((position, i) => ({
				position,
				color: [[0.8, 0.2, 0.1], [0.1, 0.8, 0.2], [0.2, 0.1, 0.8], [0.7, 0.7, 0.2]][i] as Rgb,
			})),
		},
		promoted: 4,
		responseMisses: 1,
		factorMisses: 4,
	},
	{
		name: 'rotation',
		spec: { bays: positions4.map((position, i) => ({ position, rotationY: [0, 0.4, -0.7, 1.1][i]! })) },
		promoted: 4,
		responseMisses: 1,
		factorMisses: 1,
	},
	{
		name: 'shelf',
		spec: {
			bays: positions4.map((position) => ({ position })),
			shelf: { center: [0.65, 1.4, 0.8], size: [0.5, 0.3, 0.5] },
		},
		promoted: 3,
		excludedReason: 'cage-intersected',
		responseMisses: 1,
		factorMisses: 1,
	},
	{
		name: 'shaft',
		spec: {
			bays: positions4.map((position) => ({ position })),
			extraBoxes: [{ id: 'shaft', center: [0.76, 1.4, 1.18], size: [0.06, 1.8, 0.06], color: 0.25 }],
		},
		promoted: 3,
		excludedReason: 'cage-intersected',
		responseMisses: 1,
		factorMisses: 1,
	},
	{
		name: 'source',
		spec: {
			bays: positions4.map((position) => ({ position })),
			extraLights: [{ position: [1.1, 1.61, 1.1], intensity: [40, 40, 40] }],
		},
		promoted: 3,
		excludedReason: 'internal-source',
		responseMisses: 1,
		factorMisses: 1,
	},
	{
		name: 'modified',
		spec: {
			bays: positions4.map((position, i) => ({
				position,
				...(i === 0 ? { size: [0.7, 0.4, 0.3] as [number, number, number] } : {}),
			})),
		},
		promoted: 4,
		groups: 2,
		responseMisses: 2,
		factorMisses: 2,
	},
	{
		name: 'wall',
		spec: {
			bays: positions4.map((position) => ({ position })),
			coloredWall: { x: 1.75, color: [0.9, 0.05, 0.05], z: 1.6, width: 2 },
		},
		promoted: 4,
		responseMisses: 1,
		factorMisses: 1,
	},
];

function assemblyOf(result: DiffuseResult) {
	const stats = result.work.assembly;
	expect(stats).toBeDefined();
	return stats!;
}

describe('D4 boundary engine witnesses', () => {
	for (const witness of witnesses) {
		it(`matches exact elimination on ${witness.name} while keeping global closure`, async () => {
			const boundary = await run(witness.spec, baseOptions({ assemblies: 'boundary' }));
			const exact = await run(witness.spec, baseOptions({ assemblies: 'exact' }));
			const b = assemblyOf(boundary.result);
			const e = assemblyOf(exact.result);
			expect(b.arm).toBe('boundary');
			expect(b.accepted).toBe(true);
			expect(b.fallbackReason).toBeNull();
			expect(b.promoted).toBe(witness.promoted);
			expect(b.responseMisses).toBe(witness.responseMisses);
			expect(b.factorMisses).toBe(witness.factorMisses ?? witness.responseMisses);
			expect(b.groups).toBe(witness.groups ?? 1);
			expect(b.heldOutResidual).toBeGreaterThan(0);
			expect(b.heldOutResidual).toBeLessThanOrEqual(0.08);
			expect(boundary.result.labels).not.toContain('assembly-fallback');
			expect(boundary.result.labels).toContain('assembly-boundary');
			expect(boundary.result.quality).toBe('provisional');
			expect(e.arm).toBe('exact');
			expect(e.accepted).toBe(true);
			expect(e.promoted).toBe(witness.promoted);
			expect(e.groups).toBe(witness.groups ?? 1);
			expect(e.heldOutResidual).toBeLessThan(1e-6);
			expect(exact.result.labels).not.toContain('assembly-fallback');
			const diff = relativePatchDifference(boundary.result, exact.result);
			expect(diff).toBeLessThan(0.09);
			expect(boundary.result.patches.keys).toEqual(exact.result.patches.keys);
			if (witness.name === 'basic') {
				expect(b.localRays).toBe(6 * 128);
				expect(b.localPatchesUnique).toBe(6);
				expect(e.factorsFactored).toBe(1);
				expect(e.factorHits).toBe(3);
			}
			if (witness.name === 'colours') {
				expect(e.factorsFactored).toBe(4);
				expect(e.factorHits).toBe(0);
			}
			if (witness.name === 'modified') {
				expect(e.factorsFactored).toBe(2);
				expect(e.factorHits).toBe(2);
			}
			if ('conservationMean' in b) {
				expect(b.conservationMean).toBeGreaterThan(0);
				expect(b.conservationMean).toBeLessThan(0.35);
				expect(b.conservationRms).toBeLessThan(0.45);
			}
			if (witness.excludedReason) {
				const paths = bayPaths(boundary.world);
				for (const path of paths) {
					// All four bays still exist as ordinary patches, including the
					// excluded one, and keep independent incident illumination.
					const mean = bayMean(boundary.result, path);
					expect(mean.every((v) => Number.isFinite(v))).toBe(true);
					expect(mean.some((v) => v > 0)).toBe(true);
				}
			}
		}, 120000);
	}

	it('gives each occurrence distinct incident illumination under shared transport', async () => {
		const { result, world } = await run(
			{ bays: positions4.map((position) => ({ position })) },
			baseOptions({ assemblies: 'boundary' }),
		);
		const paths = bayPaths(world);
		const means = paths.map((path) => bayMean(result, path));
		for (const mean of means) expect(mean.every((v) => v > 0)).toBe(true);
		const reds = means.map((m) => m[0]);
		expect(Math.max(...reds) - Math.min(...reds)).toBeGreaterThan(0.01);
		// Distinct per-occurrence exitance, not one copied prototype field.
		expect(new Set(means.map((m) => m[0].toFixed(5))).size).toBeGreaterThan(1);
	}, 120000);

	it('preserves mutual exterior receiver bounce and fails closed in self-only mode', async () => {
		const spec: BayWorldOptions = {
			bays: positions4.map((position) => ({ position })),
			coloredWall: { x: 1.75, color: [0.9, 0.05, 0.05], z: 1.6, width: 2 },
		};
		const boundary = await run(spec, baseOptions({ assemblies: 'boundary' }), {
			receivers: receiptReceivers,
			gatherRays: 128,
		});
		const exact = await run(spec, baseOptions({ assemblies: 'exact' }), {
			receivers: receiptReceivers,
			gatherRays: 128,
		});
		const off = await run(spec, baseOptions({ assemblies: 'off' }), {
			receivers: receiptReceivers,
			gatherRays: 128,
		});
		const selfOnly = await run(spec, baseOptions({ assemblies: 'boundary', assemblySelfOnly: true }), {
			receivers: receiptReceivers,
			gatherRays: 128,
		});
		const totalDiff = relativeReceiverDifference(boundary.result, exact.result, receiptReceivers.length);
		expect(totalDiff).toBeLessThan(0.12);
		const offDiff = relativeReceiverDifference(boundary.result, off.result, receiptReceivers.length);
		expect(offDiff).toBeLessThan(0.12);
		// Direct and first bounce come from the same direct field and receiver rows.
		for (let i = 0; i < receiptReceivers.length * 3; i++) {
			expect(Math.abs(boundary.result.receivers.direct[i]! - exact.result.receivers.direct[i]!)).toBeLessThan(1e-9);
			expect(Math.abs(boundary.result.receivers.bounceOne[i]! - exact.result.receivers.bounceOne[i]!)).toBeLessThan(1e-5);
		}
		// Global closure gives a positive remaining return, including the red wall.
		let boundaryRemainingRed = 0;
		let selfRemainingMax = 0;
		let exactRemainingRed = 0;
		for (let receiver = 0; receiver < receiptReceivers.length; receiver++) {
			boundaryRemainingRed += boundary.result.receivers.remaining[receiver * 3]!;
			exactRemainingRed += exact.result.receivers.remaining[receiver * 3]!;
			for (let c = 0; c < 3; c++) {
				const index = receiver * 3 + c;
				expect(Math.abs(boundary.result.receivers.remaining[index]! - exact.result.receivers.remaining[index]!)).toBeLessThan(
					Math.max(0.02, Math.abs(exact.result.receivers.remaining[index]!) * 0.15),
				);
				expect(selfOnly.result.receivers.remaining[index]!).toBeCloseTo(0, 10);
				selfRemainingMax = Math.max(selfRemainingMax, Math.abs(selfOnly.result.receivers.remaining[index]!));
			}
		}
		expect(boundaryRemainingRed).toBeGreaterThan(0);
		expect(exactRemainingRed).toBeGreaterThan(0);
		expect(selfRemainingMax).toBeLessThan(1e-10);
		const selfDiff = relativeReceiverDifference(selfOnly.result, exact.result, receiptReceivers.length);
		expect(selfDiff).toBeGreaterThan(0.02);
		expect(selfOnly.result.receivers.direct).toEqual(boundary.result.receivers.direct);
		const b = assemblyOf(boundary.result);
		const s = assemblyOf(selfOnly.result);
		expect('selfOnly' in b && b.selfOnly).toBe(false);
		expect('selfOnly' in s && s.selfOnly).toBe(true);
		expect(selfOnly.result.labels).toContain('assembly-self-only');
		expect(selfOnly.result.labels).not.toContain('assembly-boundary');
		expect(s.accepted).toBe(false);
		for (let r = 0; r < receiptReceivers.length; r++)
			for (let c = 0; c < 3; c++) expect(receiverTotal(boundary.result, r, c)).toBeGreaterThan(0);
	}, 180000);

	it('keeps excluded shelf, shaft and source bays on independent incident light', async () => {
		for (const witness of witnesses.filter((w) => w.excludedReason)) {
			const boundary = await run(witness.spec, baseOptions({ assemblies: 'boundary' }));
			const exact = await run(witness.spec, baseOptions({ assemblies: 'exact' }));
			const paths = bayPaths(boundary.world);
			const within = (result: DiffuseResult, path: string) => {
				const indexB = new Map(exact.result.patches.keys.map((key, i) => [key, i]));
				let diff = 0;
				let base = 0;
				for (let i = 0; i < result.patches.keys.length; i++) {
					const key = result.patches.keys[i]!;
					if (!key.startsWith(`${path}|`)) continue;
					const j = indexB.get(key)!;
					for (let c = 0; c < 3; c++) {
						const av = result.patches.b[i * 3 + c]!;
						const bv = exact.result.patches.b[j * 3 + c]!;
						diff += (av - bv) ** 2;
						base += bv ** 2;
					}
				}
				return Math.sqrt(diff / Math.max(base, 1e-30));
			};
			// Every bay, including the excluded occurrence, must match exact locally.
			for (const path of paths) expect(within(boundary.result, path)).toBeLessThan(0.12);
			const means = paths.map((path) => bayMean(boundary.result, path));
			const spread = Math.max(...means.map((m) => m[0])) - Math.min(...means.map((m) => m[0]));
			expect(spread).toBeGreaterThan(0.01);
		}
	}, 180000);
});

describe('D4 production behaviour, fallback and caches', () => {
	it('falls back on a failed held-out residual and repairs on the next run', async () => {
		const spec = { bays: positions4.map((position) => ({ position })) };
		const { world } = await install(spec);
		const engine = new DiffuseEngine(baseOptions({ assemblies: 'boundary' }));
		const request = () => ({
			reflectance: world.reflectance(),
			sources: world.sources,
			receivers: [],
			changes: world.take(),
			gatherRays: 0,
		});
		const cold = (await engine.update(world.scene, request())) as DiffuseResult;
		expect(assemblyOf(cold).accepted).toBe(true);
		// Force a held-out residual failure with an impossible tolerance.
		const failing = (await new DiffuseEngine(
			baseOptions({ assemblies: 'boundary', assemblyResidualTolerance: 0 }),
		).update(world.scene, {
			...request(),
			changes: [],
		})) as DiffuseResult;
		expect(assemblyOf(failing).accepted).toBe(false);
		expect(failing.labels).toContain('assembly-fallback');
		expect(assemblyOf(failing).fallbackReason).toBe('held-out-residual');
		expect(failing.patches.b.every(Number.isFinite)).toBe(true);
		// The failed arm does not damage the retained warm engine; a valid run still works.
		const repaired = (await engine.update(world.scene, {
			...request(),
			changes: [],
		})) as DiffuseResult;
		expect(assemblyOf(repaired).accepted).toBe(true);
		expect(repaired.labels).not.toContain('assembly-fallback');
		expect(relativePatchDifference(repaired, cold)).toBeLessThan(1e-12);
	}, 120000);

	it('handles override and Undo with response reuse, factor cache and identical repair', async () => {
		const { world } = await install({ bays: positions4.map((position) => ({ position })) });
		const engine = new DiffuseEngine(baseOptions({ assemblies: 'boundary' }));
		const request = () => ({
			reflectance: world.reflectance(),
			sources: world.sources,
			receivers: [],
			changes: world.take(),
			gatherRays: 0,
		});
		const cold = (await engine.update(world.scene, request())) as DiffuseResult;
		const b0 = assemblyOf(cold);
		expect(b0.responseMisses).toBe(1);
		expect(b0.factorMisses).toBe(1);
		const bytes0 = cold.work.memory.assembly;
		const original = world.bays[0]!.material.color.clone();
		world.bays[0]!.material.color.setRGB(0.9, 0.05, 0.05);
		await world.install();
		const overridden = (await engine.update(world.scene, request())) as DiffuseResult;
		const b1 = assemblyOf(overridden);
		expect(b1.responseHits).toBe(1);
		expect(b1.responseMisses).toBe(0);
		expect(b1.factorMisses).toBeGreaterThan(0);
		expect(overridden.labels).not.toContain('assembly-fallback');
		expect(relativePatchDifference(overridden, cold)).toBeGreaterThan(0.001);
		expect(overridden.work.memory.assembly).toBeGreaterThanOrEqual(bytes0);
		world.bays[0]!.material.color.copy(original);
		await world.install();
		const undone = (await engine.update(world.scene, request())) as DiffuseResult;
		const b2 = assemblyOf(undone);
		expect(b2.responseHits).toBe(1);
		expect(b2.factorHits).toBeGreaterThanOrEqual(3);
		expect(relativePatchDifference(undone, cold)).toBe(0);
		expect(undone.work.memory.assembly).toBe(overridden.work.memory.assembly);
		// Repeated warm runs hit the caches and keep memory on a plateau.
		const repeat = (await engine.update(world.scene, {
			...request(),
			changes: [],
		})) as DiffuseResult;
		const b3 = assemblyOf(repeat);
		expect(b3.responseHits).toBe(1);
		expect(b3.factorHits).toBeGreaterThanOrEqual(4);
		expect(repeat.work.memory.assembly).toBe(undone.work.memory.assembly);
		expect(repeat.work.retainedBytes).toBe(undone.work.retainedBytes);
		expect(relativePatchDifference(repeat, undone)).toBe(0);
	}, 180000);

	it('enforces FP16 parity and falls back to FP32 on rejection', async () => {
		const spec = { bays: positions4.map((position) => ({ position })) };
		const fp32 = await run(spec, baseOptions({ assemblies: 'boundary', assemblyFp16: 'off' }));
		const accepted = await run(spec, baseOptions({ assemblies: 'boundary', assemblyFp16: 'auto', assemblyFp16Tolerance: 0.01 }));
		const b = assemblyOf(accepted.result);
		expect('fp16' in b && b.fp16).toBe('accepted');
		expect('fp16Parity' in b && b.fp16Parity).toBeGreaterThan(0);
		expect('fp16Parity' in b && b.fp16Parity).toBeLessThanOrEqual(0.01);
		expect(relativePatchDifference(accepted.result, fp32.result)).toBeLessThan(0.02);
		const rejected = await run(spec, baseOptions({ assemblies: 'boundary', assemblyFp16: 'auto', assemblyFp16Tolerance: 0 }));
		const r = assemblyOf(rejected.result);
		expect('fp16' in r && r.fp16).toBe('rejected');
		expect('fp16Parity' in r && r.fp16Parity).toBeGreaterThan(0);
		expect(r.accepted).toBe(true);
		expect(relativePatchDifference(rejected.result, fp32.result)).toBeLessThan(1e-6);
	}, 180000);

	it('keeps flat cuts and reports the D2 error check for cutBudget', async () => {
		const spec = { bays: positions4.map((position) => ({ position })) };
		const flat = await run(spec, baseOptions({ assemblies: 'boundary' }));
		const cut16 = await run(spec, baseOptions({ assemblies: 'boundary', assemblyCutBudget: 16 }));
		const cut64 = await run(spec, baseOptions({ assemblies: 'boundary', assemblyCutBudget: 64 }));
		const b16 = assemblyOf(cut16.result);
		const b64 = assemblyOf(cut64.result);
		expect('cutBudget' in b16 && b16.cutBudget).toBe(16);
		expect('cutAccepted' in b16 && b16.cutAccepted).toBe(false);
		expect('cutReason' in b16 && b16.cutReason).toBe('D2-bound-exceeds-tolerance');
		expect('cutAccepted' in b64 && b64.cutAccepted).toBe(true);
		expect('cutReason' in b64 && b64.cutReason).toBe('accepted');
		// Rejected cut leaves flat solve bit-identical; accepted exact cut is flat.
		expect(relativePatchDifference(cut16.result, flat.result)).toBeLessThan(1e-12);
		expect(relativePatchDifference(cut64.result, flat.result)).toBeLessThan(1e-12);
	}, 180000);

	it('respects auto threshold and keeps production on the off default', async () => {
		const spec = { bays: positions4.map((position) => ({ position })) };
		const off = await run(spec, baseOptions({ assemblies: 'off' }));
		const autoOff = await run(spec, baseOptions({ assemblies: 'auto', assemblyMinInstances: 5 }));
		expect(autoOff.result.work.assembly ?? null).toBeNull();
		expect(relativePatchDifference(autoOff.result, off.result)).toBe(0);
		const auto = await run(spec, baseOptions({ assemblies: 'auto' }));
		expect(assemblyOf(auto.result).arm).toBe('boundary');
		expect(assemblyOf(auto.result).accepted).toBe(true);
		expect(DEFAULT_OPTIONS.assemblies).toBe('off');
		expect('assemblies' in PRODUCTION_DIFFUSE_OPTIONS).toBe(false);
	}, 120000);

	it('excludes a cage sliced by a rectangle emitter whose centre and sampled corners are outside', async () => {
		const spec: BayWorldOptions = {
			bays: positions4.map((position) => ({ position })),
			// yz rectangle at x=1.0: centre z=0.6 and every sampled corner lie outside
			// bay-0's cage, but the rectangle crosses the cage interior.
			extraRects: [{ center: [1.0, 1.4, 0.6], u: [0, 0.2, 0], v: [0, 0, 0.7], radiance: [40, 40, 40] }],
		};
		const boundary = await run(spec, baseOptions({ assemblies: 'boundary' }));
		const exact = await run(spec, baseOptions({ assemblies: 'exact' }));
		const b = assemblyOf(boundary.result);
		expect(b.accepted).toBe(true);
		expect(b.promoted).toBe(3);
		expect(boundary.result.labels).toContain('assembly-boundary');
		expect(relativePatchDifference(boundary.result, exact.result)).toBeLessThan(0.1);
	}, 180000);

	it('moves one repeated bay to a coloured neighbour and intersects a cage, keeping BLAS and light', async () => {
		const spec: BayWorldOptions = {
			bays: positions4.map((position) => ({ position })),
			coloredWall: { x: 1.75, color: [0.9, 0.05, 0.05], z: 1.6, width: 2 },
		};
		const { world, installWork: baseInstall } = await install(spec);
		const engine = new DiffuseEngine(baseOptions({ assemblies: 'boundary' }));
		const request = () => ({
			reflectance: world.reflectance(),
			sources: world.sources,
			receivers: receiptReceivers,
			changes: world.take(),
			gatherRays: 64,
		});
		const first = (await engine.update(world.scene, request())) as DiffuseResult;
		const b0 = assemblyOf(first);
		expect(b0.responseMisses).toBe(1);
		// Rigidly move bay-0 nearer the coloured wall; BLAS and response stay shared.
		world.bays[0]!.mesh.position.set(1.1, 1.4, 1.35);
		const movedInstall = await world.install();
		expect(movedInstall.work.blasBuilds).toBe(0);
		expect(movedInstall.work.meshInstalls).toBe(0);
		expect(movedInstall.work.meshUploadBytes).toBe(0);
		expect(movedInstall.work.geometryBytes).toBe(baseInstall.geometryBytes);
		const moved = (await engine.update(world.scene, request())) as DiffuseResult;
		const b1 = assemblyOf(moved);
		expect(b1.accepted).toBe(true);
		expect(b1.responseHits).toBe(1);
		expect(b1.promoted).toBe(4);
		expect(moved.labels).not.toContain('assembly-fallback');
		const exactMoved = await runInstalled(world, baseOptions({ assemblies: 'exact' }), {
			receivers: receiptReceivers,
			gatherRays: 64,
		});
		expect(relativePatchDifference(moved, exactMoved)).toBeLessThan(0.1);
		expect(relativeReceiverDifference(moved, exactMoved, receiptReceivers.length)).toBeLessThan(0.15);
		// Intersect a cage with another instance: response invalidates only that bay,
		// BLAS remains shared and both bay fields are independently checked.
		const { world: shelfWorld, installWork: shelfInstall } = await install({
			bays: positions4.map((position) => ({ position })),
			shelf: { center: [0.65, 1.4, 0.8], size: [0.5, 0.3, 0.5] },
		});
		expect(shelfInstall.meshInstalls).toBe(3);
		expect(shelfInstall.occurrenceRecords).toBe(6);
		expect(shelfInstall.geometryBytes).toBeGreaterThan(0);
		const shelfBoundary = await runInstalled(shelfWorld, baseOptions({ assemblies: 'boundary' }));
		const shelfExact = await runInstalled(shelfWorld, baseOptions({ assemblies: 'exact' }));
		expect(assemblyOf(shelfBoundary).promoted).toBe(3);
		expect(relativePatchDifference(shelfBoundary, shelfExact)).toBeLessThan(0.09);
		const paths = bayPaths(shelfWorld);
		const means = paths.map((path) => bayMean(shelfBoundary, path));
		expect(new Set(means.map((m) => m[0].toFixed(4))).size).toBeGreaterThan(1);
	}, 180000);
});
