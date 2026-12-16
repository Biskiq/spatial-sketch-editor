import {
	admitSimultaneousAllocation,
	evaluateAllocationPlan,
	type AllocationPlan,
} from '$lib/render/g4/allocation';
import { createRawMeasureStore } from '$lib/render/g4/measure-store';
import {
	expandUpperTriangleToFullMatrix,
	iidMeanCovariance,
	outerProductUpperTriangle,
	packFullMatrixToUpperTriangle,
	quadraticFormUpperTriangle,
	upperTriangleDiagonalIndices,
	validateSecondMomentWitness,
} from '$lib/render/g4/moments';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import { verifyReplayMetadata } from '$lib/render/g4/sampling-plan';
import { createBasisLayout } from '$lib/render/g4/units';
import { describe, expect, it } from 'vitest';
import {
	fieldUnits,
	HALL_TRIAL_CEILINGS,
	makeClosedRoot,
	makeSamplingPlan,
	makeSmallAllocationPlan,
	makeSnapshot,
	makeSurfaceAddress,
	makeWorkedExampleDomain,
	MIB,
	radiometricCoupledUnits,
	rgbOnlyBasis,
	scalarPowerBasis,
} from './g4-fixtures';

describe('G4 Authority 4 & 5: Worked vertical example (Part 1 §2D) and joined invariants', () => {
	it('reproduces every exact number of the vertical example, jackknife variance 17/16, pending source C and hide/restore B', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const planA = makeSamplingPlan(snapshot, { sourceId: 'A', baseGain: 3 });
		const planB = makeSamplingPlan(snapshot, { sourceId: 'B', baseGain: 1 });
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [planA, planB],
		});

		// A chunk 1: 1 launch carrying two events (1 and 2 = 3 on leaf-1).
		const resA1 = ownership.reserveRange({
			snapshot,
			plan: planA,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'att-a1',
			allocationPlan: makeSmallAllocationPlan('p-a1'),
		});
		expect(resA1.ok).toBe(true);
		const rA0 = makeClosedRoot({
			plan: planA,
			ordinal: 0,
			events: [
				{ eventId: 'a0-e1', u: 0.2, v: 0.2, power: 1 },
				{ eventId: 'a0-e2', u: 0.3, v: 0.3, power: 2 },
			],
		});
		if (resA1.ok) expect(store.commitRange(resA1.handle, [rA0]).ok).toBe(true);

		// A chunk 2: 3 launches -> miss, (0, 4) on leaf-2, miss.
		const resA2 = ownership.reserveRange({
			snapshot,
			plan: planA,
			replicateId: 'rep-0',
			firstOrdinal: 1,
			count: 3,
			attemptId: 'att-a2',
			allocationPlan: makeSmallAllocationPlan('p-a2'),
		});
		expect(resA2.ok).toBe(true);
		const rA1 = makeClosedRoot({ plan: planA, ordinal: 1, events: [] });
		const rA2 = makeClosedRoot({
			plan: planA,
			ordinal: 2,
			events: [{ eventId: 'a2-e1', u: 1.5, v: 0.5, power: 4 }],
		});
		const rA3 = makeClosedRoot({ plan: planA, ordinal: 3, events: [] });
		if (resA2.ok) expect(store.commitRange(resA2.handle, [rA1, rA2, rA3]).ok).toBe(true);

		// B: 2 launches -> (4, 2) and (0, 6).
		const resB = ownership.reserveRange({
			snapshot,
			plan: planB,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 2,
			attemptId: 'att-b1',
			allocationPlan: makeSmallAllocationPlan('p-b1'),
		});
		expect(resB.ok).toBe(true);
		const rB0 = makeClosedRoot({
			plan: planB,
			ordinal: 0,
			events: [
				{ eventId: 'b0-e1', u: 0.5, v: 0.5, power: 4 },
				{ eventId: 'b0-e2', u: 1.2, v: 0.5, power: 2 },
			],
		});
		const rB1 = makeClosedRoot({
			plan: planB,
			ordinal: 1,
			events: [{ eventId: 'b1-e1', u: 1.4, v: 0.5, power: 6 }],
		});
		if (resB.ok) expect(store.commitRange(resB.handle, [rB0, rB1]).ok).toBe(true);

		// Check single committed draw set counts & replay verification.
		const counts = store.getCommittedCounts();
		expect(counts.bySource).toEqual([
			{ sourceId: 'A', roots: 4, misses: 2 },
			{ sourceId: 'B', roots: 2, misses: 0 },
		]);
		const replayA = store.deriveReplayMetadata('A');
		expect(replayA.ok).toBe(true);
		if (replayA.ok) {
			const aIntervals = counts.committedIntervals.filter((i) => i.sourceId === 'A');
			expect(verifyReplayMetadata(replayA.value, planA, aIntervals)).toEqual([]);
		}

		// Read leaf-1, leaf-2, leaf-3 at current gains A=2 (base 3), B=3 (base 1).
		const gains = { A: 2, B: 3 };
		const read1 = store.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains,
		});
		const read2 = store.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-2' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains,
		});
		const read3 = store.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-3' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains,
		});
		expect(read1.status).toBe('measured');
		expect(read2.status).toBe('measured');
		expect(read3.status).toBe('measured');
		if (read1.status === 'measured' && read2.status === 'measured' && read3.status === 'measured') {
			// A raw densities at base gain: (3/4, 1/3, 0). B raw densities at base gain: (2, 4/3, 0).
			expect(read1.sourceContributions[0]!.rawDensityBase[0]).toBeCloseTo(3 / 4, 12);
			expect(read2.sourceContributions[0]!.rawDensityBase[0]).toBeCloseTo(1 / 3, 12);
			expect(read3.sourceContributions[0]!.rawDensityBase[0]).toBe(0);
			expect(read1.sourceContributions[1]!.rawDensityBase[0]).toBeCloseTo(2, 12);
			expect(read2.sourceContributions[1]!.rawDensityBase[0]).toBeCloseTo(4 / 3, 12);
			// Combined density: (13/2, 38/9, 0).
			expect(read1.combinedDensity[0]).toBeCloseTo(13 / 2, 12);
			expect(read2.combinedDensity[0]).toBeCloseTo(38 / 9, 12);
			expect(read3.combinedDensity[0]).toBe(0);
			expect(read3.isSampledZero).toBe(true);
		}

		// Domain integral: A base 7/4, A scaled 7/6, B base 6, B scaled 18, combined 115/6.
		// A's integrated IID variance of the mean = 17/16 (componentwise marginal sum 9/16 + 16/16 = 25/16 is wrong!).
		const integral = store.readDomainIntegral({
			domainKey: 'dom-a',
			functional: { kind: 'power' },
			sourceFilter: null,
			gains,
		});
		expect(integral.status).toBe('measured');
		if (integral.status === 'measured') {
			expect(integral.sourceContributions[0]!.integratedFluxBase[0]).toBeCloseTo(7 / 4, 12);
			expect(integral.sourceContributions[0]!.integratedFluxScaled[0]).toBeCloseTo(7 / 6, 12);
			expect(integral.sourceContributions[1]!.integratedFluxBase[0]).toBeCloseTo(6, 12);
			expect(integral.sourceContributions[1]!.integratedFluxScaled[0]).toBeCloseTo(18, 12);
			expect(integral.combinedIntegratedFlux[0]).toBeCloseTo(115 / 6, 12);
			const covA = integral.sourceContributions[0]!.integratedCovarianceBase;
			expect(covA.ok).toBe(true);
			if (covA.ok) {
				expect(covA.upperTriangle[0]).toBeCloseTo(17 / 16, 12);
				// Leave-one-out jackknife check on root totals [3, 0, 4, 0]:
				const totals = [3, 0, 4, 0];
				const fullMean = 7 / 4;
				const jackMeans = totals.map((_, omit) =>
					totals.reduce((s, v, idx) => (idx === omit ? s : s + v), 0) / 3,
				);
				const jackVar =
					(3 / 4) * jackMeans.reduce((s, m) => s + (m - fullMean) ** 2, 0);
				expect(covA.upperTriangle[0]).toBeCloseTo(jackVar, 12);
			}
		}

		// Capture immutable read snapshot BEFORE hiding/adding misses.
		const genBefore = store.createReadSnapshot();

		// Hide B (gain = 0) and restore B (gain = 3): must preserve exact 115/6 on same histories.
		const hiddenB = store.readDomainIntegral({
			domainKey: 'dom-a',
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 2, B: 0 },
		});
		expect(hiddenB.status === 'measured' && hiddenB.combinedIntegratedFlux[0]).toBeCloseTo(7 / 6, 12);
		const restoredB = store.readDomainIntegral({
			domainKey: 'dom-a',
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 2, B: 3 },
		});
		expect(restoredB.status === 'measured' && restoredB.combinedIntegratedFlux[0]).toBeCloseTo(115 / 6, 12);

		// Two further misses on A change A's base integral from 7/4 to 7/6.
		const resA3 = ownership.reserveRange({
			snapshot,
			plan: planA,
			replicateId: 'rep-0',
			firstOrdinal: 4,
			count: 2,
			attemptId: 'att-a3',
			allocationPlan: makeSmallAllocationPlan('p-a3'),
		});
		expect(resA3.ok).toBe(true);
		if (resA3.ok) {
			expect(
				store.commitRange(resA3.handle, [
					makeClosedRoot({ plan: planA, ordinal: 4, events: [] }),
					makeClosedRoot({ plan: planA, ordinal: 5, events: [] }),
				]).ok,
			).toBe(true);
		}
		const afterMisses = store.readDomainIntegral({
			domainKey: 'dom-a',
			functional: { kind: 'power' },
			sourceFilter: ['A'],
			gains: { A: 3 },
		});
		expect(afterMisses.status === 'measured' && afterMisses.combinedIntegratedFlux[0]).toBeCloseTo(7 / 6, 12);

		// Earlier snapshot still reads 115/6 immutably!
		const oldSnapRead = genBefore.readDomainIntegral({
			domainKey: 'dom-a',
			functional: { kind: 'power' },
			sourceFilter: null,
			gains,
		});
		expect(oldSnapRead.status === 'measured' && oldSnapRead.combinedIntegratedFlux[0]).toBeCloseTo(115 / 6, 12);

		// Additional source C with zero roots and positive gain makes the request pending.
		const planC = makeSamplingPlan(snapshot, { sourceId: 'C', baseGain: 1 });
		const storeWithC = createRawMeasureStore({
			domain,
			ownership: createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS),
			basisLayout: scalarPowerBasis(),
			plans: [planA, planC],
		});
		const pending = storeWithC.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 2, C: 1 },
		});
		expect(pending.status).toBe('pending');
		if (pending.status === 'pending') expect(pending.pendingSourceIds).toEqual(['A', 'C']);
	});

	it('enforces chunk invariance, atomic rollback, idempotent duplicates, unsealed isolation and ABA revocation', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		const plan = makeSamplingPlan(snapshot, { sourceId: 'A', baseGain: 1 });
		const ownership1 = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const store1 = createRawMeasureStore({
			domain,
			ownership: ownership1,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});
		const roots = [
			makeClosedRoot({ plan, ordinal: 0, events: [{ eventId: 'e0', u: 0.2, v: 0.2, power: 3 }] }),
			makeClosedRoot({ plan, ordinal: 1, events: [] }),
			makeClosedRoot({ plan, ordinal: 2, events: [{ eventId: 'e2', u: 1.2, v: 0.2, power: 4 }] }),
			makeClosedRoot({ plan, ordinal: 3, events: [] }),
		];

		// Unsealed reservation must NEVER count in N_ir!
		const unsealed = ownership1.reserveRange({
			snapshot,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 2,
			attemptId: 'att-unsealed',
			allocationPlan: makeSmallAllocationPlan('p-unsealed'),
		});
		expect(unsealed.ok).toBe(true);
		expect(store1.getCommittedCounts().bySource).toEqual([]);
		if (unsealed.ok) ownership1.cancelReservation(unsealed.handle);

		// Commit [0, 4) in shuffled root order.
		const rFull = ownership1.reserveRange({
			snapshot,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 4,
			attemptId: 'att-full',
			allocationPlan: makeSmallAllocationPlan('p-full'),
		});
		expect(rFull.ok).toBe(true);
		if (rFull.ok) {
			const c = store1.commitRange(rFull.handle, [roots[3]!, roots[0]!, roots[2]!, roots[1]!]);
			expect(c.ok && !c.idempotentDuplicate && c.generation === 1).toBe(true);
			// Reusing the same one-use handle fails closed!
			expect(store1.commitRange(rFull.handle, roots).ok).toBe(false);
		}

		// Duplicate exact interval with a fresh reservation is idempotent (no double counting!).
		const rDup = ownership1.reserveRange({
			snapshot,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 4,
			attemptId: 'att-dup',
			allocationPlan: makeSmallAllocationPlan('p-dup'),
		});
		expect(rDup.ok).toBe(true);
		if (rDup.ok) {
			const dupRes = store1.commitRange(rDup.handle, roots);
			expect(dupRes.ok && dupRes.idempotentDuplicate && dupRes.generation === 1).toBe(true);
		}
		expect(store1.getCommittedCounts().bySource).toEqual([{ sourceId: 'A', roots: 4, misses: 2 }]);

		// Overlapping unequal interval [2, 4) is refused with zero state change.
		const rOverlap = ownership1.reserveRange({
			snapshot,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 2,
			count: 2,
			attemptId: 'att-ov',
			allocationPlan: makeSmallAllocationPlan('p-ov'),
		});
		expect(rOverlap.ok).toBe(true);
		if (rOverlap.ok) {
			const ov = store1.commitRange(rOverlap.handle, [roots[2]!, roots[3]!]);
			expect(ov.ok).toBe(false);
			if (!ov.ok) expect(ov.reason).toBe('overlapping-committed-range');
			ownership1.releaseReservation(rOverlap.handle);
		}

		// Atomic rollback on malformed root in a batch: [4, 6) has one valid + one cancelled root -> zero visible change.
		const rBad = ownership1.reserveRange({
			snapshot,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 4,
			count: 2,
			attemptId: 'att-bad',
			allocationPlan: makeSmallAllocationPlan('p-bad'),
		});
		expect(rBad.ok).toBe(true);
		if (rBad.ok) {
			const cancelledRoot = {
				...makeClosedRoot({ plan, ordinal: 5, events: [] }),
				status: 'cancelled' as const,
			};
			const badCommit = store1.commitRange(rBad.handle, [
				makeClosedRoot({ plan, ordinal: 4, events: [] }),
				cancelledRoot,
			]);
			expect(badCommit.ok).toBe(false);
			expect(store1.getGeneration()).toBe(1);
			expect(store1.getCommittedCounts().bySource).toEqual([{ sourceId: 'A', roots: 4, misses: 2 }]);
		}

		// ABA snapshot advance revokes pending reservations and invalidates live reads even with identical content digests!
		const pendingBeforeAba = ownership1.reserveRange({
			snapshot,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 4,
			count: 1,
			attemptId: 'att-pre-aba',
			allocationPlan: makeSmallAllocationPlan('p-pre-aba'),
		});
		expect(pendingBeforeAba.ok).toBe(true);
		const snapAba = makeSnapshot({ epoch: { project: 'proj-1', source: 1, assets: 1, acceptance: 9 } });
		const adv = ownership1.advanceSnapshot(snapAba);
		expect(adv.installGeneration).toBe(2);
		if (pendingBeforeAba.ok) {
			expect(adv.revokedReservationIds).toContain(pendingBeforeAba.handle.reservationId);
			const lateCommit = store1.commitRange(pendingBeforeAba.handle, [
				makeClosedRoot({ plan, ordinal: 4, events: [] }),
			]);
			expect(lateCommit.ok).toBe(false);
		}
		const staleRead = store1.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(staleRead.status).toBe('unavailable');
		if (staleRead.status === 'unavailable') expect(staleRead.reason).toBe('stale-snapshot');
	});

	it('eliminates source/replicate delimiter collisions, separates null vs "null" filter and enforces missing power channel', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const plan1 = makeSamplingPlan(snapshot, {
			sourceId: 'a|b',
			baseGain: 1,
			replicates: [{ replicateId: 'c', randomizationId: 'r1' }],
			plannedIntervals: [
				{
					replicateId: 'c',
					sequenceId: 'seq-0',
					firstOrdinal: 0,
					count: 2,
					samplingLaw: { kind: 'iid', lawKey: 'iid-1' },
				},
			],
		});
		const plan2 = makeSamplingPlan(snapshot, {
			sourceId: 'a',
			baseGain: 1,
			replicates: [{ replicateId: 'b|c', randomizationId: 'r2' }],
			plannedIntervals: [
				{
					replicateId: 'b|c',
					sequenceId: 'seq-0',
					firstOrdinal: 0,
					count: 2,
					samplingLaw: { kind: 'iid', lawKey: 'iid-1' },
				},
			],
		});
		const planNullLiteral = makeSamplingPlan(snapshot, {
			sourceId: 'null',
			baseGain: 1,
		});
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: rgbOnlyBasis(),
			plans: [plan1, plan2, planNullLiteral],
		});

		for (const [plan, rep, count] of [
			[plan1, 'c', 1],
			[plan2, 'b|c', 2],
			[planNullLiteral, 'rep-0', 1],
		] as const) {
			const res = ownership.reserveRange({
				snapshot,
				plan,
				replicateId: rep,
				firstOrdinal: 0,
				count,
				attemptId: `att-${plan.sourceId}`,
				allocationPlan: makeSmallAllocationPlan(`p-${plan.sourceId}`),
			});
			expect(res.ok).toBe(true);
			const batch = Array.from({ length: count }, (_, idx) =>
				makeClosedRoot({
					plan,
					replicateId: rep,
					ordinal: idx,
					events: [{ eventId: `${plan.sourceId}-${idx}`, u: 0.25, v: 0.25, power: 1, rgb: [1, 2, 3] }],
				}),
			);
			if (res.ok) expect(store.commitRange(res.handle, batch).ok).toBe(true);
		}
		expect(store.getCommittedCounts().bySourceReplicate).toEqual([
			{ sourceId: 'a', replicateId: 'b|c', roots: 2, misses: 0 },
			{ sourceId: 'a|b', replicateId: 'c', roots: 1, misses: 0 },
			{ sourceId: 'null', replicateId: 'rep-0', roots: 1, misses: 0 },
		]);

		// Literal sourceId "null" selects ONLY source "null", distinct from JS null (all sources).
		const literalNullRead = store.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'basis-channels' },
			sourceFilter: ['null'],
			gains: { null: 1 },
		});
		expect(literalNullRead.status === 'measured' && literalNullRead.selectedSourceIds).toEqual(['null']);

		// Duplicate sourceFilter entry refused.
		const dupFilter = store.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'basis-channels' },
			sourceFilter: ['a', 'a'],
			gains: { a: 1 },
		});
		expect(dupFilter.status === 'unavailable' && dupFilter.reason).toBe('duplicate-source-filter');

		// Power query against RGB-only basis fails closed (never sums RGB!).
		const noPower = store.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { a: 1, 'a|b': 1, null: 1 },
		});
		expect(noPower.status === 'unavailable' && noPower.reason).toBe('missing-power-channel');
	});

	it('rejects pilot/training purposes and unsupported non-per-source designs from RawMeasureStore', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		const ownership = createOwnershipLedger(snapshot, HALL_TRIAL_CEILINGS);
		const pilotPlan = makeSamplingPlan(snapshot, { purpose: 'training' });
		const mixturePlan = makeSamplingPlan(snapshot, { designKind: 'global-source-mixture' });

		expect(() =>
			createRawMeasureStore({
				domain,
				ownership,
				basisLayout: scalarPowerBasis(),
				plans: [pilotPlan],
			}),
		).toThrow(/Non-estimation purpose/);
		expect(() =>
			createRawMeasureStore({
				domain,
				ownership,
				basisLayout: scalarPowerBasis(),
				plans: [mixturePlan],
			}),
		).toThrow(/Unsupported sampling design/);
	});

	it('supports signed dual channels and second-moment upper-triangle-by-rows linear algebra witness', () => {
		// Upper triangle by rows for d = 4: diagonal slots are 0, 4, 7, 9.
		expect(upperTriangleDiagonalIndices(4)).toEqual([0, 4, 7, 9]);
		// Signed vector produces nonnegative diagonal squares and exact full-matrix round-trip.
		const x = [-2, 3, -1, 4];
		const upper = outerProductUpperTriangle(x);
		expect(upper[0]).toBe(4);
		expect(upper[4]).toBe(9);
		expect(upper[7]).toBe(1);
		expect(upper[9]).toBe(16);
		const full = expandUpperTriangleToFullMatrix(upper, 4);
		const repacked = packFullMatrixToUpperTriangle(full);
		expect(repacked.ok && repacked.value).toEqual(upper);
		expect(validateSecondMomentWitness(upper, 4, [[1, -1, 2, -0.5]])).toEqual([]);
		const v = [1, 2, -1, 0.5];
		const xv = x.reduce((s, val, i) => s + val * v[i]!, 0);
		expect(quadraticFormUpperTriangle(upper, v, 4)).toBeCloseTo(xv * xv, 12);
		// N < 2 refuses IID covariance.
		expect(iidMeanCovariance(x, upper, 1).ok).toBe(false);

		// Signed-dual linear map on spectral deposit cancels on one channel without falsely hiding others.
		const specSnap = makeSnapshot({ units: fieldUnits(radiometricCoupledUnits()) });
		const domain = makeWorkedExampleDomain(specSnap);
		const ownership = createOwnershipLedger(specSnap, HALL_TRIAL_CEILINGS);
		const plan = makeSamplingPlan(specSnap, {
			sourceId: 'spec-src',
			baseGain: 1,
			spectralSampling: {
				kind: 'complete-stratified-bundle',
				strata: [
					{
						stratumId: 's-blue',
						sampleCount: 1,
						selectionProbability: 1,
						minNm: 380,
						maxNm: 560,
						expectedLanes: [0],
					},
					{
						stratumId: 's-red',
						sampleCount: 1,
						selectionProbability: 1,
						minNm: 560,
						maxNm: 780,
						expectedLanes: [1],
					},
				],
			},
		});
		const dualBasis = createBasisLayout({
			layoutVersion: 1,
			dimension: 2,
			channels: [
				{ id: 'dual-0', kind: 'signed-dual', signed: true, unit: 'dual' },
				{ id: 'power', kind: 'power', signed: false, unit: 'W' },
			],
		});
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: dualBasis,
			plans: [plan],
			spectralDualMap: (nm) => [nm === 450 ? -1 : 1],
		});
		const res = ownership.reserveRange({
			snapshot: specSnap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'att-dual',
			allocationPlan: makeSmallAllocationPlan('p-dual'),
		});
		expect(res.ok).toBe(true);
		if (res.ok) {
			const root = {
				...makeClosedRoot({ plan, ordinal: 0, events: [{ eventId: 'e-d', u: 0.25, v: 0.25, power: 1 }] }),
				sink: [
					{
						eventId: 'e-d',
						historyId: 'h-arr-0',
						address: makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.25, v: 0.25 } }),
						incomingDirection: [0, 0, 1] as const,
						payload: {
							kind: 'spectral-contribution' as const,
							spectralBasisId: 'cie-v1',
							measureTag: 'radiometric-extensive' as const,
							normalizationLaw: {
								kind: 'complete-stratified-bundle' as const,
								strata: [
									{ stratumId: 's-blue', sampleCount: 1, selectionProbability: 1 },
									{ stratumId: 's-red', sampleCount: 1, selectionProbability: 1 },
								],
							},
							lanes: [
								{
									wavelengthNm: 450,
									stratumId: 's-blue',
									lane: 0,
									splitAncestry: [0, 0],
									conditionalIntegrand: 5,
									extensiveWeight: 5,
								},
								{
									wavelengthNm: 650,
									stratumId: 's-red',
									lane: 1,
									splitAncestry: [0, 0],
									conditionalIntegrand: 5,
									extensiveWeight: 5,
								},
							],
						},
					},
				],
			};
			expect(store.commitRange(res.handle, [root]).ok).toBe(true);
		}
		const read = store.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'basis-channels' },
			sourceFilter: null,
			gains: { 'spec-src': 1 },
		});
		expect(read.status).toBe('measured');
		if (read.status === 'measured') {
			expect(read.combinedDensity).toEqual([0, 10]); // signed dual cancelled to 0 while power is 10!
			expect(read.isSampledZero).toBe(false);
		}
	});
});

describe('G4 simultaneous memory admission and retained historical obligations', () => {
	it('reproduces Hall 128/64 MiB trial cases, charges idle retained entries and handles transfers/shared generations', () => {
		const buildHallPlan = (planId: string, bytesCpu: number): AllocationPlan => ({
			planVersion: 2,
			planId,
			phases: [
				{ name: 'active-phase', active: true, entryIds: ['incumbent', 'work'] },
				{ name: 'idle-retained-phase', active: false, entryIds: ['incumbent', 'work', 'retained-old'] },
			],
			entries: [
				{
					id: 'incumbent',
					domain: 'cpu',
					category: 'incumbent',
					kind: 'shared',
					sharedKey: 'incumbent-world',
					bytes: 32 * MIB,
					generationKey: 'g0',
					generationState: 'current',
					provenance: 'incumbent',
					live: true,
				},
				{
					id: 'work',
					domain: 'cpu',
					category: 'committed-measure',
					kind: 'independent',
					bytes: bytesCpu,
					generationKey: 'g1',
					generationState: 'incoming',
					provenance: 'g4',
					live: true,
				},
				{
					id: 'retained-old',
					domain: 'cpu',
					category: 'retained-generation',
					kind: 'independent',
					bytes: 16 * MIB,
					generationKey: 'g0',
					generationState: 'retained',
					provenance: 'g4-old',
					live: true,
				},
			],
			ceilings: HALL_TRIAL_CEILINGS,
			headroomBytes: 0,
			sharedHeadroomOwner: 'frame',
			streaming: true,
		});

		// 32 + 77.125 + 16 = 125.125 MiB <= 128 MiB -> fits; idle retained phase IS charged!
		const fits = evaluateAllocationPlan(buildHallPlan('hall-4src', Math.round(77.125 * MIB)));
		expect(fits.ok).toBe(true);
		if (fits.ok) {
			expect(fits.peakBytes.cpu).toBe(Math.round(125.125 * MIB));
			expect(fits.breakdown.cpu.retainedBytes).toBe(16 * MIB);
		}
		// 32 + 125.125 + 16 = 173.125 MiB > 128 MiB -> refused!
		const refused = evaluateAllocationPlan(buildHallPlan('hall-8src', Math.round(125.125 * MIB)));
		expect(refused.ok).toBe(false);

		// Smaller real ceiling overrides trial ceiling cleanly.
		const tighter = admitSimultaneousAllocation([buildHallPlan('hall-4src', 40 * MIB)], {
			policyCeilings: { cpu: 64 * MIB, gpu: 32 * MIB },
		});
		expect(tighter.ok).toBe(false);
	});

	it('preserves mathematical witness for two-patch propagated radiosity (local zero != propagated zero) and W7 composite algebra', () => {
		// Two equal patches with unit reflectance, off-diagonal F = 1/4, b = (0, 1):
		// B1 = B2/4, B2 = 1 + B1/4 => B = (4/15, 16/15); patch 1 has local zero yet 4/(15π) returned radiance!
		let b1 = 0;
		let b2 = 1;
		for (let iter = 0; iter < 60; iter++) {
			const next1 = 0.25 * b2;
			const next2 = 1 + 0.25 * b1;
			b1 = next1;
			b2 = next2;
		}
		expect(b1).toBeCloseTo(4 / 15, 12);
		expect(b2).toBeCloseTo(16 / 15, 12);
		expect(b1 / Math.PI).toBeCloseTo(4 / (15 * Math.PI), 12);

		// W7 premultiplied composite algebra: sum terms before one premultiplication.
		for (const alpha of [0, 0.25, 1]) {
			const ordinary = 2.0;
			const caustic = 4.0;
			const combinedPremul = alpha * (ordinary + caustic);
			const rasterOnlyPrimaryLost = alpha * ordinary;
			expect(combinedPremul - rasterOnlyPrimaryLost).toBeCloseTo(alpha * caustic, 12);
		}
	});
});
