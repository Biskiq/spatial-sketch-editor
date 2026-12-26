import { describe, expect, it } from 'vitest';
import {
	addLimbsAt,
	chooseFrozenQuantum,
	evaluateAdaptiveSplitContrast,
	i53ToLimbs,
	limbsToSigned,
	ResidentSourceAccumulator,
	roundPartitionTelescoping,
	roundUnbiased,
} from '$lib/render/g4/resident-pages';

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
});
