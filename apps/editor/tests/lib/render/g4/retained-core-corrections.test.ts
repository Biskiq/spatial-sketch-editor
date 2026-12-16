/**
 * G4 Stage 1a · Joined-operation witnesses for the five retained-core corrections:
 *  1. Continuous retained memory accounting across reservation, commit, snapshots,
 *     replacement, rollback and actual release under constrained capacity.
 *  2. Sampling-law-aware uncertainty (within-replicate IID, balanced independent
 *     replicates, explicit withholding on RQMC/mixture/heterogeneous/unbalanced).
 *  3. Spectral normalization completeness across SamplingPlan, expected lane
 *     membership, normalization law, algebraic weighting and closed history.
 *  4. Physical unit compatibility and explicitly qualified W <-> lm conversion.
 *  5. Atomic numerical commitment with exact observable before/after invariance.
 */
import type { AllocationPlan } from '$lib/render/g4/allocation';
import { G4_IDENTITY_VERSION, G4_SPECTRAL_VERSION } from '$lib/render/g4/contract';
import { admitClosedRootHistory, type RootHistoryInput } from '$lib/render/g4/incident-history';
import {
	normalizeDiscreteQuadratureNode,
	normalizeFullDomainSample,
	normalizeSelectedStratumSample,
	normalizeStratifiedBundle,
} from '$lib/render/g4/incident-quantity';
import { createRawMeasureStore } from '$lib/render/g4/measure-store';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import { EMPTY_PREFIX_FLAGS } from '$lib/render/g4/path';
import { readSamplingPlanSpec } from '$lib/render/g4/sampling-plan';
import {
	createBasisLayout,
	samePowerBasis,
	type QualifiedUnitConversion,
	type SourceUnits,
} from '$lib/render/g4/units';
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
	rgbPlusPowerBasis,
	scalarPowerBasis,
} from './g4-fixtures';

describe('Correction 1 · Continuous retained memory accounting under constrained capacity', () => {
	it('maintains continuous charging across reservation, commit, snapshot, replacement, rollback and release', () => {
		const snap1 = makeSnapshot({ epoch: { project: 'proj-1', source: 1, assets: 1, acceptance: 1 } });
		const snap2 = makeSnapshot({ epoch: { project: 'proj-1', source: 2, assets: 1, acceptance: 2 } });
		const domain1 = makeWorkedExampleDomain(snap1);
		const domain2 = makeWorkedExampleDomain(snap2);
		const plan1 = makeSamplingPlan(snap1, { sourceId: 'A', baseGain: 1 });
		const plan2 = makeSamplingPlan(snap2, { sourceId: 'A', baseGain: 1 });
		const ceiling = { cpu: 100 * MIB, gpu: 64 * MIB };
		const ownership = createOwnershipLedger(snap1, ceiling);
		const store1 = createRawMeasureStore({
			domain: domain1,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan1],
		});

		// 1. Reserve 60 MiB on snap1.
		const r1 = ownership.reserveRange({
			snapshot: snap1,
			plan: plan1,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'att-1',
			allocationPlan: makeSmallAllocationPlan('p1', 60 * MIB, { ceilings: ceiling }),
		});
		expect(r1.ok).toBe(true);
		expect(ownership.getStatus().peakReservedBytes.cpu).toBe(60 * MIB);
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(0);
		expect(ownership.getStatus().peakLiveBytes.cpu).toBe(60 * MIB);

		// 2. Commit transitions reservation continuously into resident storage (NEVER drops to 0).
		if (!r1.ok) return;
		const c1 = store1.commitRange(r1.handle, [
			makeClosedRoot({ plan: plan1, ordinal: 0, events: [{ eventId: 'e0', u: 0.25, v: 0.25, power: 10 }] }),
		]);
		expect(c1.ok).toBe(true);
		const afterCommit = ownership.getStatus();
		expect(afterCommit.activeReservationCount).toBe(0);
		expect(afterCommit.residentHoldingCount).toBe(1);
		expect(afterCommit.peakReservedBytes.cpu).toBe(0);
		expect(afterCommit.peakResidentBytes.cpu).toBe(60 * MIB);
		expect(afterCommit.peakLiveBytes.cpu).toBe(60 * MIB);

		// Cancelling an already-consumed reservation refuses and never drops resident bytes.
		expect(ownership.cancelReservation(r1.handle)).toEqual({ ok: false, reason: 'already-consumed' });
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(60 * MIB);

		// 3. Over-capacity reservation (60 resident + 60 incoming = 120 > 100) is refused.
		const rOver = ownership.reserveRange({
			snapshot: snap1,
			plan: plan1,
			replicateId: 'rep-0',
			firstOrdinal: 1,
			count: 1,
			attemptId: 'att-over',
			allocationPlan: makeSmallAllocationPlan('p-over', 60 * MIB, { ceilings: ceiling }),
		});
		expect(rOver.ok).toBe(false);
		if (!rOver.ok) expect(rOver.reason).toBe('allocation-refused');

		// Retained read snapshot (60 store + 60 clone = 120 > 100) is also refused cleanly.
		const snapRefused = store1.tryCreateReadSnapshot();
		expect(snapRefused.ok).toBe(false);
		if (!snapRefused.ok) expect(snapRefused.reason).toBe('allocation-refused');
		expect(ownership.getStatus().residentHoldingCount).toBe(1);

		// 4. Simultaneous reservation that fits (60 + 30 = 90 <= 100) + rollback restores 60 MiB cleanly.
		const rFit = ownership.reserveRange({
			snapshot: snap1,
			plan: plan1,
			replicateId: 'rep-0',
			firstOrdinal: 1,
			count: 1,
			attemptId: 'att-fit',
			allocationPlan: makeSmallAllocationPlan('p-fit', 30 * MIB, { ceilings: ceiling }),
		});
		expect(rFit.ok).toBe(true);
		expect(ownership.getStatus().peakLiveBytes.cpu).toBe(90 * MIB);
		if (rFit.ok) {
			expect(ownership.cancelReservation(rFit.handle)).toEqual({ ok: true, status: 'released' });
		}
		expect(ownership.getStatus().peakLiveBytes.cpu).toBe(60 * MIB);
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(60 * MIB);

		// 5. Replacement (advanceSnapshot): prior committed storage transitions to retained and stays charged!
		const adv = ownership.advanceSnapshot(snap2);
		expect(adv.installGeneration).toBe(2);
		expect(adv.retainedHoldingIds).toHaveLength(1);
		expect(ownership.getStatus().retainedHoldingCount).toBe(1);
		expect(ownership.getStatus().peakLiveBytes.cpu).toBe(60 * MIB);

		const store2 = createRawMeasureStore({
			domain: domain2,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan2],
		});
		// Cannot admit 60 MiB replacement while old 60 MiB is still retained (120 > 100).
		const repOver = ownership.reserveRange({
			snapshot: snap2,
			plan: plan2,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'att-rep-over',
			allocationPlan: makeSmallAllocationPlan('p-rep-over', 60 * MIB, { ceilings: ceiling }),
		});
		expect(repOver.ok).toBe(false);

		// 30 MiB replacement DOES fit simultaneously (60 retained + 30 incoming = 90 <= 100).
		const repFit = ownership.reserveRange({
			snapshot: snap2,
			plan: plan2,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'att-rep-fit',
			allocationPlan: makeSmallAllocationPlan('p-rep-fit', 30 * MIB, { ceilings: ceiling }),
		});
		expect(repFit.ok).toBe(true);
		if (repFit.ok) {
			const c2 = store2.commitRange(repFit.handle, [
				makeClosedRoot({ plan: plan2, ordinal: 0, events: [{ eventId: 'e2', u: 0.25, v: 0.25, power: 25 }] }),
			]);
			expect(c2.ok).toBe(true);
		}
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(90 * MIB);
		expect(ownership.getStatus().residentHoldingCount).toBe(2);
		expect(ownership.getStatus().retainedHoldingCount).toBe(1);

		// 6. Actual release of store1 drops retained 60 MiB and frees capacity for snapshots & new ranges.
		expect(store1.release()).toEqual({ ok: true, status: 'released' });
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(30 * MIB);
		expect(ownership.getStatus().retainedHoldingCount).toBe(0);
		const readReleasedStore = store1.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(readReleasedStore.status === 'unavailable' && readReleasedStore.reason).toBe('store-released');

		// 7. Retained read snapshot on store2 charges its own 30 MiB (30 + 30 = 60 <= 100), survives store2.release(), and frees on release().
		const snap2Res = store2.tryCreateReadSnapshot();
		expect(snap2Res.ok).toBe(true);
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(60 * MIB);
		if (snap2Res.ok) {
			expect(store2.release()).toEqual({ ok: true, status: 'released' });
			expect(ownership.getStatus().peakResidentBytes.cpu).toBe(30 * MIB);
			const snapRead = snap2Res.reader.readRawMeasure({
				support: { kind: 'leaf', leafId: 'leaf-1' },
				functional: { kind: 'power' },
				sourceFilter: null,
				gains: { A: 1 },
			});
			expect(snapRead.status === 'measured' && snapRead.combinedDensity[0]).toBeCloseTo(25, 12);
			expect(snap2Res.reader.release()).toEqual({ ok: true, status: 'released' });
			expect(ownership.getStatus().peakResidentBytes.cpu).toBe(0);
			const afterSnapRelease = snap2Res.reader.readRawMeasure({
				support: { kind: 'leaf', leafId: 'leaf-1' },
				functional: { kind: 'power' },
				sourceFilter: null,
				gains: { A: 1 },
			});
			expect(afterSnapRelease.status === 'unavailable' && afterSnapRelease.reason).toBe('snapshot-released');
		}
	});

	it('handles distinct retainedAllocationPlan, atomic replacesResident and transient idempotent duplicate delivery', () => {
		const snap = makeSnapshot();
		const domain = makeWorkedExampleDomain(snap);
		const plan = makeSamplingPlan(snap, { sourceId: 'A', baseGain: 1 });
		const ceiling = { cpu: 50 * MIB, gpu: 32 * MIB };
		const ownership = createOwnershipLedger(snap, ceiling);
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});

		// Stage with 40 MiB peak, retain 20 MiB post-commit.
		const r1 = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'att-stage',
			allocationPlan: makeSmallAllocationPlan('stage-40', 40 * MIB, { ceilings: ceiling }),
			retainedAllocationPlan: makeSmallAllocationPlan('retain-20', 20 * MIB, { ceilings: ceiling }),
		});
		expect(r1.ok).toBe(true);
		expect(ownership.getStatus().peakLiveBytes.cpu).toBe(40 * MIB);
		const root0 = makeClosedRoot({ plan, ordinal: 0, events: [{ eventId: 'e0', u: 0.25, v: 0.25, power: 4 }] });
		if (r1.ok) expect(store.commitRange(r1.handle, [root0]).ok).toBe(true);
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(20 * MIB);

		// Idempotent duplicate delivery consumes transient reservation without adding another 20 MiB!
		const rDup = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'att-dup',
			allocationPlan: makeSmallAllocationPlan('dup-15', 15 * MIB, { ceilings: ceiling }),
		});
		expect(rDup.ok).toBe(true);
		expect(ownership.getStatus().peakLiveBytes.cpu).toBe(35 * MIB);
		if (rDup.ok) {
			const dupRes = store.commitRange(rDup.handle, [root0]);
			expect(dupRes.ok && dupRes.idempotentDuplicate).toBe(true);
		}
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(20 * MIB);
		expect(ownership.getStatus().residentHoldingCount).toBe(1);

		// Shared incumbent (10 MiB shared) + committed independent (15 MiB) -> snapshot clones only 15 MiB independent (10 + 15 + 15 = 40 <= 50 MiB).
		const ownShared = createOwnershipLedger(snap, ceiling);
		const storeShared = createRawMeasureStore({
			domain,
			ownership: ownShared,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});
		const sharedPlan: AllocationPlan = {
			planVersion: 2,
			planId: 'with-shared',
			phases: [{ name: 'commit', active: true, entryIds: ['inc', 'own'] }],
			entries: [
				{
					id: 'inc',
					domain: 'cpu',
					category: 'incumbent',
					kind: 'shared',
					sharedKey: 'world-inc',
					bytes: 10 * MIB,
					generationKey: 'g0',
					generationState: 'current',
					provenance: 'incumbent',
					live: true,
				},
				{
					id: 'own',
					domain: 'cpu',
					category: 'committed-measure',
					kind: 'independent',
					bytes: 15 * MIB,
					generationKey: 'g1',
					generationState: 'incoming',
					provenance: 'g4',
					live: true,
				},
			],
			ceilings: ceiling,
			headroomBytes: 0,
			sharedHeadroomOwner: 'frame-0',
			streaming: true,
		};
		const rSh = ownShared.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'att-sh',
			allocationPlan: sharedPlan,
		});
		if (rSh.ok) expect(storeShared.commitRange(rSh.handle, [root0]).ok).toBe(true);
		expect(ownShared.getStatus().peakResidentBytes.cpu).toBe(25 * MIB);
		const snapSh = storeShared.tryCreateReadSnapshot();
		expect(snapSh.ok).toBe(true);
		expect(ownShared.getStatus().peakResidentBytes.cpu).toBe(40 * MIB); // 10 shared + 15 store + 15 snapshot!
	});
});

describe('Correction 2 · Sampling-law-aware uncertainty', () => {
	it('withholds uncertainty on single-replicate RQMC, mixture and heterogeneous laws, and computes exact balanced replicate covariance', () => {
		const snap = makeSnapshot();
		const domain = makeWorkedExampleDomain(snap);

		// 1. Single-replicate rqmc-prefix MUST withhold uncertainty (never mint IID covariance!).
		const rqmcSinglePlan = makeSamplingPlan(snap, {
			sourceId: 'A',
			baseGain: 1,
			plannedIntervals: [
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-0',
					firstOrdinal: 0,
					count: 4,
					samplingLaw: { kind: 'rqmc-prefix', lawKey: 'sobol-owen', scrambleKind: 'owen' },
				},
			],
		});
		const own1 = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);
		const store1 = createRawMeasureStore({
			domain,
			ownership: own1,
			basisLayout: scalarPowerBasis(),
			plans: [rqmcSinglePlan],
		});
		const r1 = own1.reserveRange({
			snapshot: snap,
			plan: rqmcSinglePlan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 2,
			attemptId: 'a1',
			allocationPlan: makeSmallAllocationPlan('p-rqmc-1'),
		});
		if (r1.ok) {
			store1.commitRange(r1.handle, [
				makeClosedRoot({ plan: rqmcSinglePlan, ordinal: 0, events: [{ eventId: 'e0', u: 0.25, v: 0.25, power: 2 }] }),
				makeClosedRoot({ plan: rqmcSinglePlan, ordinal: 1, events: [{ eventId: 'e1', u: 0.25, v: 0.25, power: 6 }] }),
			]);
		}
		const rqmcRead = store1.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(rqmcRead.status).toBe('measured');
		if (rqmcRead.status === 'measured') {
			const cov = rqmcRead.sourceContributions[0]!.integratedFluxCovarianceBase;
			expect(cov.ok).toBe(false);
			if (!cov.ok) expect(cov.reason).toBe('non-iid-sampling-law');
		}
		const rqmcInt = store1.readDomainIntegral({
			domainKey: 'dom-a',
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(rqmcInt.status).toBe('measured');
		if (rqmcInt.status === 'measured') {
			const cov = rqmcInt.sourceContributions[0]!.integratedCovarianceBase;
			expect(cov.ok).toBe(false);
			if (!cov.ok) expect(cov.reason).toBe('non-iid-sampling-law');
		}

		// 2. Single-replicate mixture MUST withhold uncertainty.
		const mixturePlan = makeSamplingPlan(snap, {
			sourceId: 'A',
			baseGain: 1,
			plannedIntervals: [
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-0',
					firstOrdinal: 0,
					count: 4,
					samplingLaw: { kind: 'mixture', lawKey: 'mix-1', componentKeys: ['c0', 'c1'] },
				},
			],
		});
		const ownMix = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);
		const storeMix = createRawMeasureStore({
			domain,
			ownership: ownMix,
			basisLayout: scalarPowerBasis(),
			plans: [mixturePlan],
		});
		const rMix = ownMix.reserveRange({
			snapshot: snap,
			plan: mixturePlan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 2,
			attemptId: 'amix',
			allocationPlan: makeSmallAllocationPlan('p-mix'),
		});
		if (rMix.ok) {
			storeMix.commitRange(rMix.handle, [
				makeClosedRoot({ plan: mixturePlan, ordinal: 0, events: [{ eventId: 'm0', u: 0.25, v: 0.25, power: 2 }] }),
				makeClosedRoot({ plan: mixturePlan, ordinal: 1, events: [{ eventId: 'm1', u: 0.25, v: 0.25, power: 6 }] }),
			]);
		}
		const mixRead = storeMix.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(mixRead.status === 'measured' && !mixRead.sourceContributions[0]!.integratedFluxCovarianceBase.ok).toBe(true);
		if (mixRead.status === 'measured' && !mixRead.sourceContributions[0]!.integratedFluxCovarianceBase.ok)
			expect(mixRead.sourceContributions[0]!.integratedFluxCovarianceBase.reason).toBe('unsupported-sampling-design');

		// 3. Single replicate with heterogeneous lawKeys across sequences MUST withhold uncertainty.
		const heteroPlan = makeSamplingPlan(snap, {
			sourceId: 'A',
			baseGain: 1,
			plannedIntervals: [
				{ replicateId: 'rep-0', sequenceId: 'seq-0', firstOrdinal: 0, count: 2, samplingLaw: { kind: 'iid', lawKey: 'iid-a' } },
				{ replicateId: 'rep-0', sequenceId: 'seq-1', firstOrdinal: 2, count: 2, samplingLaw: { kind: 'iid', lawKey: 'iid-b' } },
			],
		});
		const ownH = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);
		const storeH = createRawMeasureStore({
			domain,
			ownership: ownH,
			basisLayout: scalarPowerBasis(),
			plans: [heteroPlan],
		});
		const rh0 = ownH.reserveRange({
			snapshot: snap,
			plan: heteroPlan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 2,
			attemptId: 'h0',
			allocationPlan: makeSmallAllocationPlan('ph0'),
		});
		const rh1 = ownH.reserveRange({
			snapshot: snap,
			plan: heteroPlan,
			replicateId: 'rep-0',
			firstOrdinal: 2,
			count: 2,
			attemptId: 'h1',
			allocationPlan: makeSmallAllocationPlan('ph1'),
		});
		if (rh0.ok && rh1.ok) {
			storeH.commitRange(rh0.handle, [
				makeClosedRoot({ plan: heteroPlan, ordinal: 0, events: [{ eventId: 'h0', u: 0.25, v: 0.25, power: 2 }] }),
				makeClosedRoot({ plan: heteroPlan, ordinal: 1, events: [{ eventId: 'h1', u: 0.25, v: 0.25, power: 4 }] }),
			]);
			storeH.commitRange(rh1.handle, [
				makeClosedRoot({ plan: heteroPlan, ordinal: 2, events: [{ eventId: 'h2', u: 0.25, v: 0.25, power: 6 }] }),
				makeClosedRoot({ plan: heteroPlan, ordinal: 3, events: [{ eventId: 'h3', u: 0.25, v: 0.25, power: 8 }] }),
			]);
		}
		const heteroRead = storeH.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(heteroRead.status === 'measured' && !heteroRead.sourceContributions[0]!.integratedFluxCovarianceBase.ok).toBe(true);
		if (heteroRead.status === 'measured' && !heteroRead.sourceContributions[0]!.integratedFluxCovarianceBase.ok)
			expect(heteroRead.sourceContributions[0]!.integratedFluxCovarianceBase.reason).toBe('heterogeneous-sampling-laws');

		// 4. Multi-replicate balanced RQMC-prefix (R = 3, identical prefix [0, 2)): exact replicate-level variance!
		const rqmcMultiPlan = makeSamplingPlan(snap, {
			sourceId: 'A',
			baseGain: 1,
			replicates: [
				{ replicateId: 'rep-0', randomizationId: 'rand-0' },
				{ replicateId: 'rep-1', randomizationId: 'rand-1' },
				{ replicateId: 'rep-2', randomizationId: 'rand-2' },
			],
			plannedIntervals: [
				{ replicateId: 'rep-0', sequenceId: 'seq-0', firstOrdinal: 0, count: 4, samplingLaw: { kind: 'rqmc-prefix', lawKey: 'sobol-owen', scrambleKind: 'owen' } },
				{ replicateId: 'rep-1', sequenceId: 'seq-0', firstOrdinal: 0, count: 4, samplingLaw: { kind: 'rqmc-prefix', lawKey: 'sobol-owen', scrambleKind: 'owen' } },
				{ replicateId: 'rep-2', sequenceId: 'seq-0', firstOrdinal: 0, count: 4, samplingLaw: { kind: 'rqmc-prefix', lawKey: 'sobol-owen', scrambleKind: 'owen' } },
			],
		});
		const ownM = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);
		const storeM = createRawMeasureStore({
			domain,
			ownership: ownM,
			basisLayout: scalarPowerBasis(),
			plans: [rqmcMultiPlan],
		});
		// Replicate means: rep-0 -> (2+6)/2 = 4, rep-1 -> (5+7)/2 = 6, rep-2 -> (8+8)/2 = 8.
		// Grand mean = 6; sample var of means = ((4-6)^2 + 0 + (8-6)^2) / 2 = 4; var(grand mean) = 4 / 3!
		const repData: readonly [string, number, number][] = [
			['rep-0', 2, 6],
			['rep-1', 5, 7],
			['rep-2', 8, 8],
		];
		for (const [repId, p0, p1] of repData) {
			const res = ownM.reserveRange({
				snapshot: snap,
				plan: rqmcMultiPlan,
				replicateId: repId,
				firstOrdinal: 0,
				count: 2,
				attemptId: `att-${repId}`,
				allocationPlan: makeSmallAllocationPlan(`pm-${repId}`),
			});
			if (res.ok) {
				storeM.commitRange(res.handle, [
					makeClosedRoot({ plan: rqmcMultiPlan, replicateId: repId, ordinal: 0, events: [{ eventId: `${repId}-0`, u: 0.25, v: 0.25, power: p0 }] }),
					makeClosedRoot({ plan: rqmcMultiPlan, replicateId: repId, ordinal: 1, events: [{ eventId: `${repId}-1`, u: 0.25, v: 0.25, power: p1 }] }),
				]);
			}
		}
		const multiRead = storeM.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(multiRead.status).toBe('measured');
		if (multiRead.status === 'measured') {
			const cov = multiRead.sourceContributions[0]!.integratedFluxCovarianceBase;
			expect(cov.ok).toBe(true);
			if (cov.ok) {
				expect(cov.estimator).toBe('independent-replicates');
				expect(cov.samplingLawKind).toBe('rqmc-prefix');
				expect(cov.count).toBe(3);
				expect(cov.upperTriangle[0]).toBeCloseTo(4 / 3, 12);
			}
		}

		// 5. Adding an extra range to rep-0 makes replicate counts unequal (4 vs 2 vs 2) -> MUST withhold!
		const rUnbal = ownM.reserveRange({
			snapshot: snap,
			plan: rqmcMultiPlan,
			replicateId: 'rep-0',
			firstOrdinal: 2,
			count: 2,
			attemptId: 'att-unbal',
			allocationPlan: makeSmallAllocationPlan('pm-unbal'),
		});
		if (rUnbal.ok) {
			storeM.commitRange(rUnbal.handle, [
				makeClosedRoot({ plan: rqmcMultiPlan, replicateId: 'rep-0', ordinal: 2, events: [] }),
				makeClosedRoot({ plan: rqmcMultiPlan, replicateId: 'rep-0', ordinal: 3, events: [] }),
			]);
		}
		const unbalRead = storeM.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(unbalRead.status === 'measured' && !unbalRead.sourceContributions[0]!.integratedFluxCovarianceBase.ok).toBe(true);
		if (unbalRead.status === 'measured' && !unbalRead.sourceContributions[0]!.integratedFluxCovarianceBase.ok)
			expect(unbalRead.sourceContributions[0]!.integratedFluxCovarianceBase.reason).toBe('unequal-replicate-counts');

		// 6. Equal count (2 vs 2) across a complete 2-replicate design, but mismatched RQMC ordinal prefixes ([0, 2) vs [2, 4)) -> MUST withhold!
		const rqmcTwoRepPlan = makeSamplingPlan(snap, {
			sourceId: 'A',
			baseGain: 1,
			replicates: [
				{ replicateId: 'rep-0', randomizationId: 'rand-0' },
				{ replicateId: 'rep-1', randomizationId: 'rand-1' },
			],
			plannedIntervals: [
				{ replicateId: 'rep-0', sequenceId: 'seq-0', firstOrdinal: 0, count: 4, samplingLaw: { kind: 'rqmc-prefix', lawKey: 'sobol-owen', scrambleKind: 'owen' } },
				{ replicateId: 'rep-1', sequenceId: 'seq-0', firstOrdinal: 0, count: 4, samplingLaw: { kind: 'rqmc-prefix', lawKey: 'sobol-owen', scrambleKind: 'owen' } },
			],
		});
		const ownMis = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);
		const storeMis = createRawMeasureStore({
			domain,
			ownership: ownMis,
			basisLayout: scalarPowerBasis(),
			plans: [rqmcTwoRepPlan],
		});
		const rm0 = ownMis.reserveRange({
			snapshot: snap,
			plan: rqmcTwoRepPlan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 2,
			attemptId: 'mis-0',
			allocationPlan: makeSmallAllocationPlan('pmis0'),
		});
		const rm1 = ownMis.reserveRange({
			snapshot: snap,
			plan: rqmcTwoRepPlan,
			replicateId: 'rep-1',
			firstOrdinal: 2,
			count: 2,
			attemptId: 'mis-1',
			allocationPlan: makeSmallAllocationPlan('pmis1'),
		});
		if (rm0.ok && rm1.ok) {
			storeMis.commitRange(rm0.handle, [
				makeClosedRoot({ plan: rqmcTwoRepPlan, replicateId: 'rep-0', ordinal: 0, events: [] }),
				makeClosedRoot({ plan: rqmcTwoRepPlan, replicateId: 'rep-0', ordinal: 1, events: [] }),
			]);
			storeMis.commitRange(rm1.handle, [
				makeClosedRoot({ plan: rqmcTwoRepPlan, replicateId: 'rep-1', ordinal: 2, events: [] }),
				makeClosedRoot({ plan: rqmcTwoRepPlan, replicateId: 'rep-1', ordinal: 3, events: [] }),
			]);
		}
		const misRead = storeMis.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(misRead.status === 'measured' && !misRead.sourceContributions[0]!.integratedFluxCovarianceBase.ok).toBe(true);
		if (misRead.status === 'measured' && !misRead.sourceContributions[0]!.integratedFluxCovarianceBase.ok)
			expect(misRead.sourceContributions[0]!.integratedFluxCovarianceBase.reason).toBe('mismatched-rqmc-prefixes');
	});
});

describe('Correction 3 · Spectral normalization completeness and plan/history correspondence', () => {
	it('enforces plan spectralSampling, rejects incomplete bundles, duplicate lanes, incompatible weights and ancestry mismatches', () => {
		const specSnap = makeSnapshot({ units: fieldUnits(radiometricCoupledUnits()) });
		const domain = makeWorkedExampleDomain(specSnap);
		const stratifiedPlan = makeSamplingPlan(specSnap, {
			sourceId: 'S',
			baseGain: 1,
			spectralSampling: {
				kind: 'complete-stratified-bundle',
				strata: [
					{ stratumId: 's-blue', sampleCount: 2, selectionProbability: 0.5, minNm: 380, maxNm: 540, expectedLanes: [0, 1] },
					{ stratumId: 's-red', sampleCount: 1, selectionProbability: 0.5, minNm: 540, maxNm: 780, expectedLanes: [2] },
				],
			},
		});

		// Plan-level rejection: spectral plan missing spectralSampling or using incompatible quadrature law.
		const missingSpec = readSamplingPlanSpec({ ...stratifiedPlan.getSpec(), spectralSampling: undefined });
		expect(missingSpec.ok).toBe(false);
		if (!missingSpec.ok) expect(missingSpec.issues.map((i) => i.code)).toContain('missing-spectral-sampling');

		const wrongQuad = readSamplingPlanSpec({
			...stratifiedPlan.getSpec(),
			spectralSampling: {
				kind: 'discrete-shared-quadrature',
				quadratureId: 'q1',
				nodes: [{ nodeKey: 'n1', wavelengthNm: 550, nodeWeight: 1, selectionProbability: 1 }],
			},
		});
		expect(wrongQuad.ok).toBe(false);
		if (!wrongQuad.ok) expect(wrongQuad.issues.map((i) => i.code)).toContain('incompatible-quadrature-sampling');

		// Positive control: complete bundle normalized through incident-normalization.ts matches plan & history!
		const bundle = normalizeStratifiedBundle([
			{
				stratumId: 's-blue',
				selectionProbability: 0.5,
				samples: [
					{ kind: 'unweighted-conditional', wavelengthNm: 440, lane: 0, splitAncestry: [0], conditionalIntegrand: 4 },
					{ kind: 'unweighted-conditional', wavelengthNm: 480, lane: 1, splitAncestry: [0], conditionalIntegrand: 6 },
				],
			},
			{
				stratumId: 's-red',
				selectionProbability: 0.5,
				samples: [
					{ kind: 'unweighted-conditional', wavelengthNm: 640, lane: 2, splitAncestry: [0], conditionalIntegrand: 10 },
				],
			},
		]);
		expect(bundle.ok).toBe(true);
		if (!bundle.ok) return;

		const buildSpectralRoot = (
			payloadOverride: Record<string, unknown>,
		): RootHistoryInput => {
			const draw = stratifiedPlan.resolveDraw('rep-0', 0);
			if (!draw.ok) throw new Error('draw');
			return {
				identityVersion: G4_IDENTITY_VERSION,
				measurementEpoch: draw.value.identity.measurementEpoch,
				snapshotKey: draw.value.snapshotKey,
				sourceId: draw.value.sourceId,
				replicateId: draw.value.replicateId,
				ordinal: draw.value.ordinal,
				sequenceId: draw.value.sequenceId,
				designEpoch: draw.value.designEpoch,
				randomizationId: draw.value.randomizationId,
				proposalEpoch: draw.value.proposalEpoch,
				proposalId: 'prop-base',
				status: 'complete',
				descendants: [
					{
						historyId: 'h0',
						parentHistoryId: null,
						lane: 0,
						splitAncestry: [],
						expectedChildCount: 1,
						bounce: 0,
						event: 'launch',
						measure: 'density',
						mediumStack: [],
						throughput: [1, 1, 1],
						prefixFlags: EMPTY_PREFIX_FLAGS,
						status: 'continuing',
						outcome: null,
					},
					{
						historyId: 'h1',
						parentHistoryId: 'h0',
						lane: 0,
						splitAncestry: [0],
						expectedChildCount: 0,
						bounce: 1,
						event: 'specular',
						measure: 'density',
						mediumStack: [],
						throughput: [1, 1, 1],
						prefixFlags: { hasSpecular: true, hasDiffuse: false, exchangeGap: false },
						status: 'terminal',
						outcome: 'incident',
					},
				],
				sink: [
					{
						eventId: 'ev-spec',
						historyId: 'h1',
						address: makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.25, v: 0.25 } }),
						incomingDirection: [0, 0, 1],
						payload: {
							kind: 'spectral-contribution',
							spectralBasisId: 'cie-v1',
							measureTag: 'radiometric-extensive',
							normalizationLaw: bundle.value.normalizationLaw,
							lanes: bundle.value.lanes,
							...payloadOverride,
						} as never,
					},
				],
			};
		};

		expect(admitClosedRootHistory(buildSpectralRoot({}), stratifiedPlan, domain).ok).toBe(true);

		// Incomplete bundle (dropped s-red sample) -> rejected!
		const incomplete = admitClosedRootHistory(
			buildSpectralRoot({ lanes: bundle.value.lanes.slice(0, 2) }),
			stratifiedPlan,
			domain,
		);
		expect(incomplete.ok).toBe(false);
		if (!incomplete.ok) expect(incomplete.issues.map((i) => i.code)).toContain('incomplete-stratified-bundle');

		// Duplicate lane contribution (lane 0 duplicated) -> rejected!
		const dupLane = admitClosedRootHistory(
			buildSpectralRoot({
				lanes: [bundle.value.lanes[0]!, bundle.value.lanes[0]!, bundle.value.lanes[2]!],
			}),
			stratifiedPlan,
			domain,
		);
		expect(dupLane.ok).toBe(false);
		if (!dupLane.ok) expect(dupLane.issues.map((i) => i.code)).toContain('duplicate-spectral-lane');

		// Incompatible weighting (double-weighted extensiveWeight = 2x expected) -> rejected!
		const badWeight = admitClosedRootHistory(
			buildSpectralRoot({
				lanes: bundle.value.lanes.map((l, idx) =>
					idx === 0 ? { ...l, extensiveWeight: l.extensiveWeight * 2 } : l,
				),
			}),
			stratifiedPlan,
			domain,
		);
		expect(badWeight.ok).toBe(false);
		if (!badWeight.ok)
			expect(badWeight.issues.map((i) => i.code)).toContain('incompatible-normalization-weight');

		// Mismatched splitAncestry relative to closed HistoryNode h1 ([0, 1] != [0]) -> rejected!
		const badAncestry = admitClosedRootHistory(
			buildSpectralRoot({
				lanes: bundle.value.lanes.map((l) => ({ ...l, splitAncestry: [0, 1] })),
			}),
			stratifiedPlan,
			domain,
		);
		expect(badAncestry.ok).toBe(false);
		if (!badAncestry.ok) expect(badAncestry.issues.map((i) => i.code)).toContain('lane-ancestry-mismatch');

		// Positive control for discrete-shared-quadrature on shared-nodes plan + selected-stratum + full-domain.
		const sharedNodesUnits: SourceUnits = {
			kind: 'radiometric',
			powerUnit: 'W',
			spectrumScale: 1,
			powerConversion: 1,
			spectral: {
				kind: 'coupled-spectral',
				observer: 'cie-1931-2deg',
				basisVersion: 1,
				minNm: 380,
				maxNm: 780,
				quadrature: 'shared-nodes',
				modelVersion: G4_SPECTRAL_VERSION,
			},
		};
		const quadSnap = makeSnapshot({ units: fieldUnits(sharedNodesUnits) });
		const quadDomain = makeWorkedExampleDomain(quadSnap);
		const quadPlan = makeSamplingPlan(quadSnap, {
			sourceId: 'Q',
			baseGain: 1,
			spectralSampling: {
				kind: 'discrete-shared-quadrature',
				quadratureId: 'q-3node',
				nodes: [{ nodeKey: 'n-550', wavelengthNm: 550, nodeWeight: 10, selectionProbability: 0.5, expectedLane: 0 }],
			},
		});
		const quadNorm = normalizeDiscreteQuadratureNode(
			{ kind: 'unweighted-conditional', wavelengthNm: 550, nodeKey: 'n-550', lane: 0, splitAncestry: [0], conditionalIntegrand: 3 },
			'q-3node',
			10,
			0.5,
		);
		expect(quadNorm.ok).toBe(true);
		const selNorm = normalizeSelectedStratumSample(
			{ kind: 'unweighted-conditional', wavelengthNm: 550, lane: 0, splitAncestry: [0], conditionalIntegrand: 3 },
			's-green',
			0.5,
			0.2,
		);
		const fullNorm = normalizeFullDomainSample(
			{ kind: 'unweighted-conditional', wavelengthNm: 550, lane: 0, splitAncestry: [0], conditionalIntegrand: 3 },
			0.5,
		);
		expect(selNorm.ok && fullNorm.ok).toBe(true);
		if (quadNorm.ok) {
			const drawQ = quadPlan.resolveDraw('rep-0', 0);
			if (!drawQ.ok) return;
			const qRoot: RootHistoryInput = {
				identityVersion: G4_IDENTITY_VERSION,
				measurementEpoch: drawQ.value.identity.measurementEpoch,
				snapshotKey: drawQ.value.snapshotKey,
				sourceId: drawQ.value.sourceId,
				replicateId: drawQ.value.replicateId,
				ordinal: drawQ.value.ordinal,
				sequenceId: drawQ.value.sequenceId,
				designEpoch: drawQ.value.designEpoch,
				randomizationId: drawQ.value.randomizationId,
				proposalEpoch: drawQ.value.proposalEpoch,
				proposalId: 'prop-base',
				status: 'complete',
				descendants: [
					{
						historyId: 'h0',
						parentHistoryId: null,
						lane: 0,
						splitAncestry: [],
						expectedChildCount: 1,
						bounce: 0,
						event: 'launch',
						measure: 'density',
						mediumStack: [],
						throughput: [1, 1, 1],
						prefixFlags: EMPTY_PREFIX_FLAGS,
						status: 'continuing',
						outcome: null,
					},
					{
						historyId: 'h1',
						parentHistoryId: 'h0',
						lane: 0,
						splitAncestry: [0],
						expectedChildCount: 0,
						bounce: 1,
						event: 'specular',
						measure: 'density',
						mediumStack: [],
						throughput: [1, 1, 1],
						prefixFlags: { hasSpecular: true, hasDiffuse: false, exchangeGap: false },
						status: 'terminal',
						outcome: 'incident',
					},
				],
				sink: [
					{
						eventId: 'ev-q',
						historyId: 'h1',
						address: makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.25, v: 0.25 } }),
						incomingDirection: [0, 0, 1],
						payload: {
							kind: 'spectral-contribution',
							spectralBasisId: 'cie-v1',
							measureTag: 'radiometric-extensive',
							normalizationLaw: quadNorm.value.normalizationLaw,
							lanes: quadNorm.value.lanes,
						},
					},
				],
			};
			expect(admitClosedRootHistory(qRoot, quadPlan, quadDomain).ok).toBe(true);
		}
	});
});

describe('Correction 4 · Physical unit compatibility and explicitly qualified conversion', () => {
	it('rejects incompatible basis/source/payload units and admits explicitly qualified lm <-> W conversion', () => {
		const snapW = makeSnapshot(); // radiometric W
		const domainW = makeWorkedExampleDomain(snapW);
		const planW = makeSamplingPlan(snapW, { sourceId: 'A', baseGain: 1, spectrumKey: 'spec-555nm' });
		const ownership = createOwnershipLedger(snapW, HALL_TRIAL_CEILINGS);

		// samePowerBasis distinguishes different spectrumScale!
		const u1: SourceUnits = { ...snapW.units.source, ...(snapW.units.source.kind === 'radiometric' ? { spectrumScale: 1 } : {}) } as SourceUnits;
		const u2: SourceUnits = { ...snapW.units.source, ...(snapW.units.source.kind === 'radiometric' ? { spectrumScale: 2 } : {}) } as SourceUnits;
		expect(samePowerBasis(u1, u2)).toBe(false);

		// 1. Constructing a RawMeasureStore with an lm basis on a W snapshot fails closed.
		const lumenBasis = createBasisLayout({
			layoutVersion: 1,
			dimension: 1,
			channels: [{ id: 'power', kind: 'power', signed: false, unit: 'lm' }],
		});
		expect(() =>
			createRawMeasureStore({ domain: domainW, ownership, basisLayout: lumenBasis, plans: [planW] }),
		).toThrow(/incompatible with accepted snapshot units/);

		// 2. Admitting relative or lm power into a W store without conversion fails with zero state change.
		const storeW = createRawMeasureStore({
			domain: domainW,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [planW],
		});
		const rBad = ownership.reserveRange({
			snapshot: snapW,
			plan: planW,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'att-bad-unit',
			allocationPlan: makeSmallAllocationPlan('p-bad-unit'),
		});
		expect(rBad.ok).toBe(true);
		const baseRoot = makeClosedRoot({ plan: planW, ordinal: 0, events: [{ eventId: 'eu', u: 0.25, v: 0.25, power: 683 }] });
		const relativeRoot = {
			...baseRoot,
			sink: [{ ...baseRoot.sink[0]!, payload: { kind: 'rgb-control' as const, workingBasis: 'linear-rec709' as const, linearRgb: [1, 1, 1] as const, power: { value: 683, basis: 'relative' as const } } }],
		};
		const lumenRoot = {
			...baseRoot,
			sink: [{ ...baseRoot.sink[0]!, payload: { kind: 'rgb-control' as const, workingBasis: 'linear-rec709' as const, linearRgb: [1, 1, 1] as const, power: { value: 683, basis: 'calibrated-lm' as const } } }],
		};
		if (rBad.ok) {
			const resRel = storeW.commitRange(rBad.handle, [relativeRoot]);
			expect(resRel.ok).toBe(false);
			expect(storeW.getGeneration()).toBe(0);
			expect(ownership.inspectCommitRight(rBad.handle, snapW).ok).toBe(true);

			const resLm = storeW.commitRange(rBad.handle, [lumenRoot]);
			expect(resLm.ok).toBe(false);
			expect(storeW.getGeneration()).toBe(0);
			expect(ownership.inspectCommitRight(rBad.handle, snapW).ok).toBe(true);
			ownership.cancelReservation(rBad.handle);
		}

		// 3. Explicitly qualified lm -> W conversion (683 lm/W on matching spectrumKey) converts 683 lm -> 1 W!
		const conversion: QualifiedUnitConversion = {
			kind: 'radiometric-photometric',
			fromUnit: 'lm',
			toUnit: 'W',
			observer: 'cie-1931-2deg',
			efficacyLmPerW: 683,
			spectrumKey: 'spec-555nm',
		};
		const ownConv = createOwnershipLedger(snapW, HALL_TRIAL_CEILINGS);
		const storeConv = createRawMeasureStore({
			domain: domainW,
			ownership: ownConv,
			basisLayout: rgbPlusPowerBasis(),
			plans: [planW],
			unitConversion: conversion,
		});
		const rConv = ownConv.reserveRange({
			snapshot: snapW,
			plan: planW,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'att-conv',
			allocationPlan: makeSmallAllocationPlan('p-conv'),
		});
		const lumenRgbRoot = {
			...baseRoot,
			sink: [
				{
					...baseRoot.sink[0]!,
					payload: {
						kind: 'rgb-control' as const,
						workingBasis: 'linear-rec709' as const,
						linearRgb: [683, 1366, 0] as const,
						power: { value: 683, basis: 'calibrated-lm' as const },
					},
				},
			],
		};
		if (rConv.ok) {
			expect(storeConv.commitRange(rConv.handle, [lumenRgbRoot]).ok).toBe(true);
		}
		const readConv = storeConv.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'basis-channels' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(readConv.status).toBe('measured');
		if (readConv.status === 'measured') {
			// Both W-unit linear-rgb channels AND power channel convert cleanly by 1/683!
			expect(readConv.combinedDensity[0]).toBeCloseTo(1, 12);
			expect(readConv.combinedDensity[1]).toBeCloseTo(2, 12);
			expect(readConv.combinedDensity[2]).toBeCloseTo(0, 12);
			expect(readConv.combinedDensity[3]).toBeCloseTo(1, 12);
		}

		// Even with lm->W conversion, relative still NEVER converts into W!
		const rStillRel = ownConv.reserveRange({
			snapshot: snapW,
			plan: planW,
			replicateId: 'rep-0',
			firstOrdinal: 1,
			count: 1,
			attemptId: 'att-still-rel',
			allocationPlan: makeSmallAllocationPlan('p-still-rel'),
		});
		if (rStillRel.ok) {
			const rel1 = makeClosedRoot({ plan: planW, ordinal: 1, events: [{ eventId: 'er1', u: 0.25, v: 0.25, power: 10 }] });
			const rel1Bad = {
				...rel1,
				sink: [{ ...rel1.sink[0]!, payload: { kind: 'rgb-control' as const, workingBasis: 'linear-rec709' as const, linearRgb: [1, 1, 1] as const, power: { value: 10, basis: 'relative' as const } } }],
			};
			expect(storeConv.commitRange(rStillRel.handle, [rel1Bad]).ok).toBe(false);
		}

		// 4. Linear functional combining channels with incompatible units ('linear-rec709' + 'W') is refused.
		const mixedUnitBasis = createBasisLayout({
			layoutVersion: 1,
			dimension: 4,
			channels: [
				{ id: 'r', kind: 'linear-rgb', signed: false, unit: 'linear-rec709' },
				{ id: 'g', kind: 'linear-rgb', signed: false, unit: 'linear-rec709' },
				{ id: 'b', kind: 'linear-rgb', signed: false, unit: 'linear-rec709' },
				{ id: 'power', kind: 'power', signed: false, unit: 'W' },
			],
		});
		const ownMixF = createOwnershipLedger(snapW, HALL_TRIAL_CEILINGS);
		const storeMixF = createRawMeasureStore({
			domain: domainW,
			ownership: ownMixF,
			basisLayout: mixedUnitBasis,
			plans: [planW],
		});
		const badFunc = storeMixF.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'linear-functional', weights: [1, 0, 0, 1], unit: 'W' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(badFunc.status === 'unavailable' && badFunc.reason).toBe('incompatible-functional-units');
		expect(rgbPlusPowerBasis().dimension).toBe(4);
	});
});

describe('Correction 5 · Atomic numerical commitment and exact before/after state invariance', () => {
	it('leaves committed measurement, counts, covariance and unconsumed reservation completely unchanged on overflow or callback failure', () => {
		const snap = makeSnapshot();
		const domain = makeWorkedExampleDomain(snap);
		const plan = makeSamplingPlan(snap, { sourceId: 'A', baseGain: 1 });
		const ownership = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});

		// Commit baseline range [0, 2): powers 10 and 20 -> mean 15, variance of mean = 25.
		const rBase = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 2,
			attemptId: 'att-base',
			allocationPlan: makeSmallAllocationPlan('p-base', 8 * MIB),
		});
		expect(rBase.ok).toBe(true);
		if (rBase.ok) {
			expect(
				store.commitRange(rBase.handle, [
					makeClosedRoot({ plan, ordinal: 0, events: [{ eventId: 'b0', u: 0.25, v: 0.25, power: 10 }] }),
					makeClosedRoot({ plan, ordinal: 1, events: [{ eventId: 'b1', u: 0.25, v: 0.25, power: 20 }] }),
				]).ok,
			).toBe(true);
		}

		const baselineGen = store.getGeneration();
		const baselineCounts = store.getCommittedCounts();
		const baselineRead = store.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		const baselineIntegral = store.readDomainIntegral({
			domainKey: 'dom-a',
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});

		// Reserve [2, 4) for adversarial overflow tests.
		const rTest = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 2,
			count: 2,
			attemptId: 'att-ovf',
			allocationPlan: makeSmallAllocationPlan('p-ovf', 4 * MIB),
		});
		expect(rTest.ok).toBe(true);
		if (!rTest.ok) return;
		const statusBeforeFail = ownership.getStatus();

		// Case A: Root 2 valid (5 W), Root 3 sums 1e308 + 1e308 -> Infinity!
		const ovfSum = store.commitRange(rTest.handle, [
			makeClosedRoot({ plan, ordinal: 2, events: [{ eventId: 'v2', u: 0.25, v: 0.25, power: 5 }] }),
			makeClosedRoot({
				plan,
				ordinal: 3,
				events: [
					{ eventId: 'o3a', u: 0.25, v: 0.25, power: 1e308 },
					{ eventId: 'o3b', u: 0.25, v: 0.25, power: 1e308 },
				],
			}),
		]);
		expect(ovfSum.ok).toBe(false);
		if (!ovfSum.ok) expect(ovfSum.reason).toBe('numerical-overflow');

		// Case B: Root 2 valid (5 W), Root 3 has 1e200 whose square 1e400 overflows sumXX!
		const ovfSquare = store.commitRange(rTest.handle, [
			makeClosedRoot({ plan, ordinal: 2, events: [{ eventId: 'v2', u: 0.25, v: 0.25, power: 5 }] }),
			makeClosedRoot({ plan, ordinal: 3, events: [{ eventId: 'o3sq', u: 0.25, v: 0.25, power: 1e200 }] }),
		]);
		expect(ovfSquare.ok).toBe(false);
		if (!ovfSquare.ok) expect(ovfSquare.reason).toBe('numerical-overflow');

		// Verify EXACT observable state invariance after BOTH failed commits!
		expect(store.getGeneration()).toBe(baselineGen);
		expect(store.getCommittedCounts()).toEqual(baselineCounts);
		expect(
			store.readRawMeasure({
				support: { kind: 'leaf', leafId: 'leaf-1' },
				functional: { kind: 'power' },
				sourceFilter: null,
				gains: { A: 1 },
			}),
		).toEqual(baselineRead);
		expect(
			store.readDomainIntegral({
				domainKey: 'dom-a',
				functional: { kind: 'power' },
				sourceFilter: null,
				gains: { A: 1 },
			}),
		).toEqual(baselineIntegral);
		// Reservation handle was NOT consumed and ownership status is unchanged!
		expect(ownership.inspectCommitRight(rTest.handle, snap).ok).toBe(true);
		expect(ownership.getStatus()).toEqual(statusBeforeFail);

		// Same unconsumed handle can now succeed on valid roots (or be cancelled cleanly)!
		const retryValid = store.commitRange(rTest.handle, [
			makeClosedRoot({ plan, ordinal: 2, events: [{ eventId: 'ok2', u: 0.25, v: 0.25, power: 10 }] }),
			makeClosedRoot({ plan, ordinal: 3, events: [{ eventId: 'ok3', u: 0.25, v: 0.25, power: 20 }] }),
		]);
		expect(retryValid.ok && retryValid.generation === 2).toBe(true);

		// Case C: Throwing spectralDualMap callback fails cleanly without consuming reservation or mutating store!
		const specSnap = makeSnapshot({ units: fieldUnits(radiometricCoupledUnits()) });
		const specDomain = makeWorkedExampleDomain(specSnap);
		const specPlan = makeSamplingPlan(specSnap, { sourceId: 'S', baseGain: 1 });
		const ownSpec = createOwnershipLedger(specSnap, HALL_TRIAL_CEILINGS);
		const dualBasis = createBasisLayout({
			layoutVersion: 1,
			dimension: 2,
			channels: [
				{ id: 'dual', kind: 'signed-dual', signed: true, unit: 'dual' },
				{ id: 'power', kind: 'power', signed: false, unit: 'W' },
			],
		});
		const storeSpec = createRawMeasureStore({
			domain: specDomain,
			ownership: ownSpec,
			basisLayout: dualBasis,
			plans: [specPlan],
			spectralDualMap: (nm) => {
				if (nm === 650) throw new Error('boom');
				return [1];
			},
		});
		const rSpec = ownSpec.reserveRange({
			snapshot: specSnap,
			plan: specPlan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'att-dual-throw',
			allocationPlan: makeSmallAllocationPlan('p-dual-throw'),
		});
		if (rSpec.ok) {
			const draw = specPlan.resolveDraw('rep-0', 0);
			if (!draw.ok) return;
			const throwRoot: RootHistoryInput = {
				identityVersion: G4_IDENTITY_VERSION,
				measurementEpoch: draw.value.identity.measurementEpoch,
				snapshotKey: draw.value.snapshotKey,
				sourceId: draw.value.sourceId,
				replicateId: draw.value.replicateId,
				ordinal: draw.value.ordinal,
				sequenceId: draw.value.sequenceId,
				designEpoch: draw.value.designEpoch,
				randomizationId: draw.value.randomizationId,
				proposalEpoch: draw.value.proposalEpoch,
				proposalId: 'prop-base',
				status: 'complete',
				descendants: [
					{
						historyId: 'h0',
						parentHistoryId: null,
						lane: 0,
						splitAncestry: [],
						expectedChildCount: 1,
						bounce: 0,
						event: 'launch',
						measure: 'density',
						mediumStack: [],
						throughput: [1, 1, 1],
						prefixFlags: EMPTY_PREFIX_FLAGS,
						status: 'continuing',
						outcome: null,
					},
					{
						historyId: 'h1',
						parentHistoryId: 'h0',
						lane: 0,
						splitAncestry: [0],
						expectedChildCount: 0,
						bounce: 1,
						event: 'specular',
						measure: 'density',
						mediumStack: [],
						throughput: [1, 1, 1],
						prefixFlags: { hasSpecular: true, hasDiffuse: false, exchangeGap: false },
						status: 'terminal',
						outcome: 'incident',
					},
				],
				sink: [
					{
						eventId: 'ev-throw',
						historyId: 'h1',
						address: makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.25, v: 0.25 } }),
						incomingDirection: [0, 0, 1],
						payload: {
							kind: 'spectral-contribution',
							spectralBasisId: 'cie-v1',
							measureTag: 'radiometric-extensive',
							normalizationLaw: { kind: 'full-domain-sampling', jointPdf: 1 },
							lanes: [{ wavelengthNm: 650, lane: 0, splitAncestry: [0], conditionalIntegrand: 5, extensiveWeight: 5 }],
						},
					},
				],
			};
			const failDual = storeSpec.commitRange(rSpec.handle, [throwRoot]);
			expect(failDual.ok).toBe(false);
			if (!failDual.ok) expect(failDual.reason).toBe('spectral-dual-map-threw');
			expect(storeSpec.getGeneration()).toBe(0);
			expect(ownSpec.inspectCommitRight(rSpec.handle, specSnap).ok).toBe(true);
		}

		// Case D: Extreme gain overflow on read fails closed as unavailable rather than emitting Infinity.
		const ovfRead = store.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1e308 },
		});
		expect(ovfRead.status === 'unavailable' && ovfRead.reason).toBe('numerical-overflow');

		// Case E: Getter-trapped root fails closed cleanly without throwing or consuming reservation.
		const rTrap = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 4,
			count: 1,
			attemptId: 'att-trap',
			allocationPlan: makeSmallAllocationPlan('p-trap'),
		});
		if (rTrap.ok) {
			const trapped = makeClosedRoot({ plan, ordinal: 4, events: [] });
			Object.defineProperty(trapped, 'sneaky', { enumerable: true, get: () => 42 });
			const trapRes = store.commitRange(rTrap.handle, [trapped]);
			expect(trapRes.ok).toBe(false);
			if (!trapRes.ok) expect(trapRes.reason).toBe('invalid-root-history');
			expect(ownership.inspectCommitRight(rTrap.handle, snap).ok).toBe(true);
			ownership.cancelReservation(rTrap.handle);
		}
		expect((makeSmallAllocationPlan('ok') as AllocationPlan).planVersion).toBe(2);
	});
});
