import { describe, expect, it } from 'vitest';
import {
	addLimbsAt,
	chooseFrozenQuantum,
	evaluateAdaptiveSplitContrast,
	i53ToLimbs,
	limbsToSigned,
	RESIDENT_EVENT_LIMIT,
	residentQuantum,
	residentRootsFit,
	ResidentSourceAccumulator,
	roundPartitionTelescoping,
	roundUnbiased,
} from '$lib/render/g4/resident-pages';
import { Ws6CasterScreenTally } from '$lib/render/g4/ws6-terminal-checks';
import { verifyReconstructedFieldScaling } from '$lib/render/g4/receiver-bridge';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { OpticalScene } from '$lib/render/optics/scene';
import {
	admitResidentHoldingInternal,
	createOwnershipLedger,
} from '$lib/render/g4/ownership';
import { buildProducerSnapshot, causticLanesFor } from '$lib/render/g4/caustic-producer';
import { freezeContract } from '$lib/render/g4/contract';

function mulberry32(seed: number) {
	let s = seed | 0;
	return () => {
		s = (s + 0x6d2b79f5) | 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

describe('resident-pages: deterministic i64 accumulation, repair, telescoping & joint SE', () => {
	it('two-word i64 addition is order-independent and exact under sum - old + new repair', () => {
		const rng = mulberry32(42);
		const Q = chooseFrozenQuantum(1e6);
		const nDeposits = 2000;
		const deposits: { rep: number; leaf: number; lane: number; val: number; u: number }[] = [];
		for (let i = 0; i < nDeposits; i++) {
			deposits.push({
				rep: Math.floor(rng() * 8),
				leaf: Math.floor(rng() * 32),
				lane: Math.floor(rng() * 3),
				val: (rng() - 0.3) * 500, // signed values (tests positive + negative carries!)
				u: rng(),
			});
		}

		const forward = new ResidentSourceAccumulator(32, 8, 3, [Q, Q, Q]);
		const reversed = new ResidentSourceAccumulator(32, 8, 3, [Q, Q, Q]);
		for (const d of deposits) forward.addDeposit(d.rep, d.leaf, d.lane, d.val, d.u, 1);
		for (let i = deposits.length - 1; i >= 0; i--) {
			const d = deposits[i]!;
			reversed.addDeposit(d.rep, d.leaf, d.lane, d.val, d.u, 1);
		}
		expect(forward.words).toEqual(reversed.words);

		// Edit 300 deposits: subtract old, add new -> must match fresh build bit-for-bit!
		const edited = deposits.map((d, i) =>
			i % 7 === 0 ? { ...d, val: (rng() - 0.4) * 700, u: rng() } : d,
		);
		const repaired = new ResidentSourceAccumulator(32, 8, 3, [Q, Q, Q]);
		repaired.words.set(forward.words);
		for (let i = 0; i < deposits.length; i++) {
			if (i % 7 !== 0) continue;
			const oldD = deposits[i]!;
			const newD = edited[i]!;
			repaired.addDeposit(oldD.rep, oldD.leaf, oldD.lane, oldD.val, oldD.u, -1);
			repaired.addDeposit(newD.rep, newD.leaf, newD.lane, newD.val, newD.u, 1);
		}
		const fresh = new ResidentSourceAccumulator(32, 8, 3, [Q, Q, Q]);
		for (const d of edited) fresh.addDeposit(d.rep, d.leaf, d.lane, d.val, d.u, 1);
		expect(repaired.words).toEqual(fresh.words);

		// Undo: subtract edited, add back original -> matches original bit-for-bit!
		for (let i = 0; i < deposits.length; i++) {
			if (i % 7 !== 0) continue;
			const oldD = deposits[i]!;
			const newD = edited[i]!;
			repaired.addDeposit(newD.rep, newD.leaf, newD.lane, newD.val, newD.u, -1);
			repaired.addDeposit(oldD.rep, oldD.leaf, oldD.lane, oldD.val, oldD.u, 1);
		}
		expect(repaired.words).toEqual(forward.words);
	});

	it('telescoping cumulative rounding conserves exact parent total across multi-cell footprints', () => {
		const rng = mulberry32(99);
		const Q = 2 ** 20;
		const parts = [0.137, 0.289, 0.004, 0.412, 0.088, 0.07];
		const total = parts.reduce((a, b) => a + b, 0);
		let meanSum = 0;
		const trials = 10_000;
		for (let t = 0; t < trials; t++) {
			const u = rng();
			const rounded = roundPartitionTelescoping(parts, Q, u);
			let sumRounded = 0;
			for (let i = 0; i < rounded.length; i++) sumRounded += rounded[i]!;
			expect(sumRounded).toBe(roundUnbiased(total, Q, u));
			meanSum += sumRounded / Q;
		}
		expect(Math.abs(meanSum / trials - total)).toBeLessThan(1e-6);
	});

	it('limb conversion handles large positive and negative values cleanly', () => {
		for (const v of [0, 1, -1, 2 ** 32, -(2 ** 32), 2 ** 45 + 12345, -(2 ** 45 + 98765)]) {
			const [lo, hi] = i53ToLimbs(v);
			expect(limbsToSigned(lo, hi)).toBe(v);
			const buf = new Uint32Array(2);
			addLimbsAt(buf, 0, lo, hi);
			const [nlo, nhi] = i53ToLimbs(-v);
			addLimbsAt(buf, 0, nlo, nhi);
			expect(limbsToSigned(buf[0]!, buf[1]!)).toBe(0);
		}
	});

	it('joint regional SE captures cross-cell correlation unlike diagonal cell variance', () => {
		const Q = 2 ** 24;
		const acc = new ResidentSourceAccumulator(4, 8, 1, [Q]);
		acc.rootCounts.fill(100);
		// Every replicate puts total mass 100 split negatively correlated between leaf 0 and leaf 1:
		// replicate r puts (50 + d_r) in leaf 0 and (50 - d_r) in leaf 1 -> union total is exact constant 100!
		const offsets = [-12, 9, -7, 15, -4, 11, -14, 2];
		for (let r = 0; r < 8; r++) {
			acc.addDeposit(r, 0, 0, 50 + offsets[r]!, 0.5);
			acc.addDeposit(r, 1, 0, 50 - offsets[r]!, 0.5);
		}
		const union = acc.readJointRegion([0, 1], 0);
		const l0 = acc.readJointRegion([0], 0);
		const l1 = acc.readJointRegion([1], 0);
		expect(union.mean).toBeCloseTo(1.0, 6);
		// True joint SE of the constant union is ~0, while naive diagonal sqrt(se0^2 + se1^2) is > 0.05!
		expect(union.se).toBeLessThan(1e-6);
		expect(Math.hypot(l0.se, l1.se)).toBeGreaterThan(0.05);
	});

	it('adaptive split contrast rejects flat noise and single outliers, accepts true caustic structure', () => {
		const rng = mulberry32(7);
		// 1) Flat noisy field (same true mean 10 across 4 equal children): should NOT split
		let falseSplits = 0;
		for (let trial = 0; trial < 50; trial++) {
			const children = Array.from({ length: 4 }, () =>
				Array.from({ length: 8 }, () => 10 + (rng() - 0.5) * 4),
			);
			const res = evaluateAdaptiveSplitContrast({
				childReplicates: children,
				childAreas: [0.25, 0.25, 0.25, 0.25],
				pilotToProductionRatio: 0.1,
			});
			if (res.shouldSplit) falseSplits++;
		}
		expect(falseSplits).toBeLessThan(10);

		// 2) Single heavy outlier in one replicate of child 0: contrast ≈ 0, should NOT split
		const outlier = [
			[100, 0, 0, 0, 0, 0, 0, 0],
			[0, 0, 0, 0, 0, 0, 0, 0],
			[0, 0, 0, 0, 0, 0, 0, 0],
			[0, 0, 0, 0, 0, 0, 0, 0],
		];
		const outRes = evaluateAdaptiveSplitContrast({
			childReplicates: outlier,
			childAreas: [0.25, 0.25, 0.25, 0.25],
			pilotToProductionRatio: 0.1,
		});
		expect(outRes.shouldSplit).toBe(false);

		// 3) True caustic structure (child 0 is 40 across all replicates, others 2): MUST split
		const caustic = [
			[40, 39, 41, 40, 38, 42, 40, 40],
			[2, 2.1, 1.9, 2, 2, 2.2, 1.8, 2],
			[2, 1.9, 2.1, 2, 2.1, 1.9, 2, 2],
			[2, 2, 2, 2.1, 1.9, 2, 2, 2],
		];
		const cRes = evaluateAdaptiveSplitContrast({
			childReplicates: caustic,
			childAreas: [0.25, 0.25, 0.25, 0.25],
			pilotToProductionRatio: 0.1,
		});
		expect(cRes.shouldSplit).toBe(true);
		expect(cRes.contrast).toBeGreaterThan(1000);
	});

	it('Finding B: mergeCaster and mergeAim preserve exact individual-root caster statistics', () => {
		const reps = 8;
		const cpu = new Ws6CasterScreenTally(reps);
		const gpu = new Ws6CasterScreenTally(reps);

		// 1) Healthy caster: 128 balanced positive roots per replicate
		for (let r = 0; r < reps; r++) {
			let sum = 0;
			let max = 0;
			for (let i = 0; i < 128; i++) {
				const w = 1 + (i % 3) * 0.2;
				cpu.add('glass-healthy', r, w, 'pane-aimed');
				sum += w;
				if (w > max) max = w;
			}
			gpu.mergeCaster('glass-healthy', r, {
				positiveRoots: 128,
				absoluteTotal: sum,
				maxAbsolute: max,
			});
			gpu.mergeAim('pane-aimed', r, {
				positiveRoots: 128,
				absoluteTotal: sum,
				maxAbsolute: max,
			});
		}

		// 2) Concentrated outlier caster: 19 tiny roots + 1 huge spike (must be flagged sparse!)
		for (let r = 0; r < reps; r++) {
			let sum = 0;
			let max = 0;
			for (let i = 0; i < 20; i++) {
				const w = i === 0 ? 1000 : 0.01;
				cpu.add('glass-spike', r, w);
				sum += w;
				if (w > max) max = w;
			}
			gpu.mergeCaster('glass-spike', r, {
				positiveRoots: 20,
				absoluteTotal: sum,
				maxAbsolute: max,
			});
		}

		// 3) Sparse caster: only 2 roots per replicate (must be flagged sparse!)
		for (let r = 0; r < reps; r++) {
			cpu.add('glass-sparse', r, 5);
			cpu.add('glass-sparse', r, 5);
			gpu.mergeCaster('glass-sparse', r, {
				positiveRoots: 2,
				absoluteTotal: 10,
				maxAbsolute: 5,
			});
		}

		const required = ['glass-healthy', 'pane-aimed', 'glass-spike', 'glass-sparse', 'glass-unseen'];
		const cpuScreen = cpu.screen('sun', required);
		const gpuScreen = gpu.screen('sun', required);
		expect(gpuScreen).toEqual(cpuScreen);
		expect(gpuScreen[0]!.sparse).toBe(false); // glass-healthy
		expect(gpuScreen[1]!.sparse).toBe(false); // pane-aimed (via byAim!)
		expect(gpuScreen[2]!.sparse).toBe(true); // glass-spike (dominant root caught!)
		expect(gpuScreen[3]!.sparse).toBe(true); // glass-sparse (low positiveRoots caught!)
		expect(gpuScreen[4]!.reasons).toContain('unobserved-caster'); // glass-unseen
	});

	it('Finding D: verifyReconstructedFieldScaling validates resident representations and catches corruption', () => {
		const cellIds = ['c0', 'c1'];
		const leafAreasM2 = new Map([
			['c0', 0.25],
			['c1', 0.5],
		]);
		// 2 replicates × 100 roots = 200 roots.
		// c0: rep0 sum = 40, rep1 sum = 60 -> cum = 100, meanExtensive = 100 / 200 = 0.5, density = 0.5 / 0.25 = 2.0
		// c1: rep0 sum = 80, rep1 sum = 120 -> cum = 200, meanExtensive = 200 / 200 = 1.0, density = 1.0 / 0.5 = 2.0
		const resEntry = {
			totalRoots: 200,
			meanExtensive: new Float64Array([0.5, 0.5, 0.5, 1.0, 1.0, 1.0]),
			replicateSums: {
				roots: [100, 100],
				dimension: 3,
				sums: new Float64Array([
					40, 40, 40, 80, 80, 80, // rep 0
					60, 60, 60, 120, 120, 120, // rep 1
				]),
			},
		};
		const resident = new Map([['sun', resEntry]]);
		const rawPlaceholder = {
			dimension: 3,
			sources: { sun: { roots: 200, baseGain: 1 } },
			cells: {},
		} as never;
		const makeField = (totalFluxBase: number[], totalFluxReconstructed: number[], roots = 200) =>
			({
				dimension: 3,
				cellIds,
				sources: {
					sun: {
						roots,
						baseGain: 1,
						gainFactor: 1,
						totalFluxBase,
						totalFluxReconstructed,
					},
				},
				cells: {
					c0: { perSource: { sun: { valuesBase: [2, 2, 2] } } },
					c1: { perSource: { sun: { valuesBase: [2, 2, 2] } } },
				},
			}) as never;

		const okCheck = verifyReconstructedFieldScaling(rawPlaceholder, makeField([1.5, 1.5, 1.5], [1.5, 1.5, 1.5]), {
			resident,
			leafAreasM2,
		});
		expect(okCheck.ok).toBe(true);
		expect(okCheck.checkedCells).toBe(2);
		expect(okCheck.maxRelativeError).toBeLessThan(1e-12);

		// Corrupt totalFluxBase -> MUST fail!
		const badBase = verifyReconstructedFieldScaling(rawPlaceholder, makeField([1.9, 1.5, 1.5], [1.5, 1.5, 1.5]), {
			resident,
			leafAreasM2,
		});
		expect(badBase.ok).toBe(false);
		expect(badBase.issues).toContain('total-flux-base-mismatch:sun:0');

		// Corrupt roots -> MUST fail!
		const badRoots = verifyReconstructedFieldScaling(
			rawPlaceholder,
			makeField([1.5, 1.5, 1.5], [1.5, 1.5, 1.5], 199),
			{ resident, leafAreasM2 },
		);
		expect(badRoots.ok).toBe(false);
		expect(badRoots.issues).toContain('roots-mismatch:sun');

		// Corrupt cumulative replicateSums -> MUST fail cumulative-roots-mismatch!
		const badCum = new Map([
			[
				'sun',
				{
					...resEntry,
					replicateSums: {
						...resEntry.replicateSums,
						sums: new Float64Array([99, 40, 40, 80, 80, 80, 60, 60, 60, 120, 120, 120]),
					},
				},
			],
		]);
		const badCumCheck = verifyReconstructedFieldScaling(
			rawPlaceholder,
			makeField([1.5, 1.5, 1.5], [1.5, 1.5, 1.5]),
			{ resident: badCum, leafAreasM2 },
		);
		expect(badCumCheck.ok).toBe(false);
		expect(badCumCheck.issues).toContain('cumulative-roots-mismatch:sun:0');
	});

	it('Finding E: a value within the bound passes the event limit, and every prefix counts in one unit', () => {
		for (const most of [1e-5, 1, 1e3, 1e6, 1e8]) {
			const Q = residentQuantum(most);
			expect(Number.isInteger(Math.log2(Q))).toBe(true);
			expect(most * Q).toBeLessThanOrEqual(RESIDENT_EVENT_LIMIT * (1 + 1e-12));
			// No coarser than it has to be.
			expect(most * Q * 2).toBeGreaterThan(RESIDENT_EVENT_LIMIT * (1 - 1e-12));
		}
		// A production source has a million roots; the worst light that many can leave still fits.
		expect(residentRootsFit(2 ** 24, 6)).toBe(true);
		expect(2 ** 24 * 6 * 8 * RESIDENT_EVENT_LIMIT).toBeLessThan(2 ** 63);
		expect(residentRootsFit(2 ** 28, 6)).toBe(false);

		// Progressive prefix additivity: prefix1 + prefix2 matches full range bit-for-bit!
		const rng = mulberry32(31415);
		const Q = residentQuantum(100);
		const full = new ResidentSourceAccumulator(4, 2, 1, [Q]);
		const prefix1 = new ResidentSourceAccumulator(4, 2, 1, [Q]);
		const prefix2 = new ResidentSourceAccumulator(4, 2, 1, [Q]);
		for (let i = 0; i < 1000; i++) {
			const r = i & 1;
			const leaf = i & 3;
			const val = (rng() - 0.25) * 80;
			const u = rng();
			full.addDeposit(r, leaf, 0, val, u, 1);
			if (i < 400) prefix1.addDeposit(r, leaf, 0, val, u, 1);
			else prefix2.addDeposit(r, leaf, 0, val, u, 1);
		}
		for (let i = 0; i < full.words.length / 2; i++) {
			const merged = new Uint32Array(2);
			addLimbsAt(merged, 0, prefix1.words[2 * i]!, prefix1.words[2 * i + 1]!);
			addLimbsAt(merged, 0, prefix2.words[2 * i]!, prefix2.words[2 * i + 1]!);
			expect(merged[0]).toBe(full.words[2 * i]);
			expect(merged[1]).toBe(full.words[2 * i + 1]);
		}
	});

	it('Finding F: simultaneous resident holdings sum in ownership ledger and release cleanly to zero', () => {
		const ceilings = { cpu: 10_000_000, gpu: 10_000_000 };
		const capacity = createOpticalCapacity(ceilings);
		const snapshot = buildProducerSnapshot(
			new OpticalScene(),
			{ project: 'p', source: 1, assets: 0, acceptance: 1 },
			'rev-1',
			causticLanesFor('spectral-first'),
		);
		const ownership = createOwnershipLedger(snapshot, ceilings);

		const makePlan = (id: string, bytes: number) =>
			freezeContract({
				planVersion: 2 as const,
				planId: `plan-${id}`,
				phases: [{ name: 'resident', active: true, entryIds: [`${id}-cpu`] }],
				entries: [
					freezeContract({
						id: `${id}-cpu`,
						domain: 'cpu' as const,
						category: 'committed-measure' as const,
						kind: 'independent' as const,
						bytes,
						generationKey: `snap:${id}`,
						generationState: 'incoming' as const,
						provenance: 'g4-resident-field',
						live: true,
					}),
				],
				ceilings,
				headroomBytes: 0,
				sharedHeadroomOwner: 'g4-ledger',
				streaming: true,
			});

		const leaseA = capacity.reserve('g4-resident-field', { cpu: 1_000_000, gpu: 0 }, 'job-scratch')!;
		const holdA = admitResidentHoldingInternal(
			ownership,
			snapshot,
			'committed-measure',
			makePlan('res-sun', 1_000_000),
			{
				token: { owner: 'g4-resident-field', tokenId: 'res-sun' },
				releaseOnSnapshotAdvance: true,
				onRelease: () => {},
			},
		);
		expect(holdA.ok).toBe(true);

		const leaseB = capacity.reserve('g4-planar-field', { cpu: 400_000, gpu: 0 }, 'job-scratch')!;
		const holdB = admitResidentHoldingInternal(
			ownership,
			snapshot,
			'committed-measure',
			makePlan('planar-sun', 400_000),
			{
				token: { owner: 'g4-planar-field', tokenId: 'planar-sun' },
				releaseOnSnapshotAdvance: true,
				onRelease: () => {},
			},
		);
		expect(holdB.ok).toBe(true);

		// Peak live CPU bytes MUST equal simultaneous sum (1,400,000), NOT max(1,000,000, 400,000)!
		const statusLive = ownership.getStatus();
		expect(statusLive.peakLiveBytes.cpu).toBe(1_400_000);
		expect(capacity.stats().used.cpu).toBe(1_400_000);

		if (holdA.ok) ownership.releaseResident(holdA.handle);
		leaseA.release();
		if (holdB.ok) ownership.releaseResident(holdB.handle);
		leaseB.release();

		const statusAfter = ownership.getStatus();
		expect(statusAfter.residentHoldingCount).toBe(0);
		expect(statusAfter.peakLiveBytes.cpu).toBe(0);
		expect(capacity.stats().used.cpu).toBe(0);
	});
});
