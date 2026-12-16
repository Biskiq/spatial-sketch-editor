/**
 * G4 Stage 1a · Joined-operation regression witnesses for independent qualification
 * corrections and observation mappings:
 *  - Confirmed Failure 1: Single authoritative resident ownership & measurement lifetime
 *    across direct external release, multi-holding stores, retained read snapshots,
 *    same-store vs cross-store replacement, and subsequent commitment refusal.
 *  - Confirmed Failure 2: Sampling-design completeness (`raw.sources`) distinguishing
 *    incomplete multi-replicate designs (pending) from genuine measured-zero and
 *    legitimate progressive partial estimation.
 *  - Unresolved Observation `surface.bound`: Generation-bound surface lookup, stale
 *    partition rejection, and stale domain refusal at store construction & live reads.
 *  - Unresolved Observation `raw.zero`: Pilot/provisional vs measured-zero classification
 *    without conflating bounded truncation or zero-gain masks with sampled-zero.
 *  - Unresolved Observation `raw.epoch`: Independently frozen estimation vs in-sample
 *    fitted estimation or shared pilot epoch / randomization contamination.
 */
import { G4_IDENTITY_VERSION } from '$lib/render/g4/contract';
import { createAcceptedDomain, validateDomainPartition, type DomainPartition } from '$lib/render/g4/domain';
import { createRawMeasureStore } from '$lib/render/g4/measure-store';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import { verifyReplayMetadata } from '$lib/render/g4/replay-verify';
import { readSamplingPlanSpec } from '$lib/render/g4/sampling-plan';
import { acceptedSnapshotKey } from '$lib/render/g4/snapshot';
import { describe, expect, it } from 'vitest';
import {
	HALL_TRIAL_CEILINGS,
	MIB,
	makeClosedRoot,
	makeSamplingPlan,
	makeSmallAllocationPlan,
	makeSnapshot,
	makeSurfaceAddress,
	makeWorkedExampleDomain,
	scalarPowerBasis,
} from './g4-fixtures';

describe('Qualification Failure 1 · Authoritative resident ownership and measurement lifetime', () => {
	it('retires live store synchronously on external releaseResident and permits subsequent 70 MiB admission under 128 MiB', () => {
		const snap = makeSnapshot();
		const domain = makeWorkedExampleDomain(snap);
		const plan = makeSamplingPlan(snap, { sourceId: 'A', baseGain: 1 });
		const ceiling = { cpu: 128 * MIB, gpu: 64 * MIB };
		const ownership = createOwnershipLedger(snap, ceiling);
		const store1 = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});

		const r1 = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'att-70-1',
			allocationPlan: makeSmallAllocationPlan('p-70-1', 70 * MIB, { ceilings: ceiling }),
		});
		expect(r1.ok).toBe(true);
		if (!r1.ok) return;

		const c1 = store1.commitRange(r1.handle, [
			makeClosedRoot({ plan, ordinal: 0, events: [{ eventId: 'e0', u: 0.25, v: 0.25, power: 10 }] }),
		]);
		expect(c1.ok).toBe(true);
		const handles = store1.listResidentHandles();
		expect(handles).toHaveLength(1);
		const h1 = handles[0]!;
		expect(ownership.isResidentLive(h1)).toBe(true);
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(70 * MIB);

		// While live, a second 70 MiB reservation must be refused under the 128 MiB ceiling.
		const blocked = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 1,
			count: 1,
			attemptId: 'att-70-blocked',
			allocationPlan: makeSmallAllocationPlan('p-70-blocked', 70 * MIB, { ceilings: ceiling }),
		});
		expect(blocked.ok).toBe(false);

		// Readable while charged.
		const beforeRelease = store1.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(beforeRelease.status).toBe('measured');

		// External release of the resident handle MUST synchronously retire store1 and drop its storage.
		expect(ownership.releaseResident(h1)).toEqual({ ok: true, status: 'released' });
		expect(ownership.isResidentLive(h1)).toBe(false);
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(0);
		expect(store1.isReleased()).toBe(true);
		expect(store1.listResidentHandles()).toEqual([]);
		expect(store1.getCommittedCounts().bySource).toEqual([]);
		expect(store1.release()).toEqual({ ok: true, status: 'already-released' });

		const afterLeaf = store1.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(afterLeaf.status).toBe('unavailable');
		if (afterLeaf.status === 'unavailable') expect(afterLeaf.reason).toBe('store-released');

		const afterIntegral = store1.readDomainIntegral({
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(afterIntegral.status).toBe('unavailable');
		if (afterIntegral.status === 'unavailable') expect(afterIntegral.reason).toBe('store-released');

		const afterReplay = store1.deriveReplayMetadata('A');
		expect(afterReplay.ok).toBe(false);
		if (!afterReplay.ok) expect(afterReplay.issues[0]!.code).toBe('store-released');

		const afterSnap = store1.tryCreateReadSnapshot();
		expect(afterSnap.ok).toBe(false);
		if (!afterSnap.ok) expect(afterSnap.reason).toBe('store-released');

		// Now 70 MiB CAN be reserved under 128 MiB because store1 is genuinely retired.
		const r2 = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'att-70-2',
			allocationPlan: makeSmallAllocationPlan('p-70-2', 70 * MIB, { ceilings: ceiling }),
		});
		expect(r2.ok).toBe(true);
		if (!r2.ok) return;

		// Retired store1 refuses commitRange WITHOUT consuming r2.handle.
		const refusedCommit = store1.commitRange(r2.handle, [
			makeClosedRoot({ plan, ordinal: 0, events: [{ eventId: 'e1', u: 0.25, v: 0.25, power: 5 }] }),
		]);
		expect(refusedCommit.ok).toBe(false);
		if (!refusedCommit.ok) expect(refusedCommit.reason).toBe('store-released');
		expect(ownership.inspectCommitRight(r2.handle, snap).ok).toBe(true);

		// A fresh store2 can commit r2 cleanly.
		const store2 = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});
		const c2 = store2.commitRange(r2.handle, [
			makeClosedRoot({ plan, ordinal: 0, events: [{ eventId: 'e2', u: 0.25, v: 0.25, power: 20 }] }),
		]);
		expect(c2.ok).toBe(true);
		const read2 = store2.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(read2.status).toBe('measured');
		if (read2.status === 'measured') expect(read2.combinedDensity[0]).toBeCloseTo(20, 12);
	});

	it('synchronously releases sibling holdings, isolates retained snapshots, and distinguishes same-store vs cross-store replacement', () => {
		const snap = makeSnapshot();
		const domain = makeWorkedExampleDomain(snap);
		const plan = makeSamplingPlan(snap, { sourceId: 'A', baseGain: 1 });
		const ceiling = { cpu: 160 * MIB, gpu: 64 * MIB };
		const ownership = createOwnershipLedger(snap, ceiling);

		// 1. Multi-holding store: releasing holding 1 synchronously releases holding 2 too.
		const multiStore = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});
		const m1 = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'm1',
			allocationPlan: makeSmallAllocationPlan('pm1', 30 * MIB, { ceilings: ceiling }),
		});
		const m2 = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 1,
			count: 1,
			attemptId: 'm2',
			allocationPlan: makeSmallAllocationPlan('pm2', 30 * MIB, { ceilings: ceiling }),
		});
		expect(m1.ok && m2.ok).toBe(true);
		if (!m1.ok || !m2.ok) return;
		expect(multiStore.commitRange(m1.handle, [makeClosedRoot({ plan, ordinal: 0, events: [] })]).ok).toBe(true);
		expect(multiStore.commitRange(m2.handle, [makeClosedRoot({ plan, ordinal: 1, events: [] })]).ok).toBe(true);
		const [mh1, mh2] = multiStore.listResidentHandles();
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(60 * MIB);

		expect(ownership.releaseResident(mh1!)).toEqual({ ok: true, status: 'released' });
		expect(multiStore.isReleased()).toBe(true);
		expect(ownership.isResidentLive(mh2!)).toBe(false);
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(0);

		// 2. Retained snapshot external release retires ONLY the snapshot; live store stays active & charged.
		const storeA = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});
		const ra1 = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'ra1',
			allocationPlan: makeSmallAllocationPlan('pa1', 40 * MIB, { ceilings: ceiling }),
		});
		expect(ra1.ok).toBe(true);
		if (!ra1.ok) return;
		expect(
			storeA.commitRange(ra1.handle, [
				makeClosedRoot({ plan, ordinal: 0, events: [{ eventId: 'a0', u: 0.25, v: 0.25, power: 12 }] }),
			]).ok,
		).toBe(true);
		const snapRes = storeA.tryCreateReadSnapshot(
			makeSmallAllocationPlan('psnap', 40 * MIB, { ceilings: ceiling }),
		);
		expect(snapRes.ok).toBe(true);
		if (!snapRes.ok) return;
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(80 * MIB);

		expect(ownership.releaseResident(snapRes.residentHandle)).toEqual({ ok: true, status: 'released' });
		expect(snapRes.reader.isReleased()).toBe(true);
		expect(snapRes.reader.getCommittedCounts().bySource).toEqual([]);
		expect(snapRes.reader.deriveReplayMetadata('A').ok).toBe(false);
		const deadSnapRead = snapRes.reader.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(deadSnapRead.status).toBe('unavailable');
		if (deadSnapRead.status === 'unavailable') expect(deadSnapRead.reason).toBe('snapshot-released');

		// storeA remains live and charged at 40 MiB.
		expect(storeA.isReleased()).toBe(false);
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(40 * MIB);

		// 3. Same-store replacesResident swaps the handle while keeping storeA live.
		const ha1 = storeA.listResidentHandles()[0]!;
		const ra2 = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 1,
			count: 1,
			attemptId: 'ra2',
			allocationPlan: makeSmallAllocationPlan('pa2', 50 * MIB, { ceilings: ceiling }),
			replacesResident: ha1,
		});
		expect(ra2.ok).toBe(true);
		if (!ra2.ok) return;
		expect(
			storeA.commitRange(ra2.handle, [
				makeClosedRoot({ plan, ordinal: 1, events: [{ eventId: 'a1', u: 0.25, v: 0.25, power: 8 }] }),
			]).ok,
		).toBe(true);
		expect(storeA.isReleased()).toBe(false);
		expect(ownership.isResidentLive(ha1)).toBe(false);
		const ha2 = storeA.listResidentHandles()[0]!;
		expect(storeA.listResidentHandles()).toHaveLength(1);
		expect(ownership.isResidentLive(ha2)).toBe(true);
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(50 * MIB);
		const sameStoreRead = storeA.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(sameStoreRead.status).toBe('measured');
		if (sameStoreRead.status === 'measured') expect(sameStoreRead.combinedDensity[0]).toBeCloseTo(10, 12);

		// 4. Cross-store replacesResident retires storeA synchronously when storeB commits.
		const storeB = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});
		const rb1 = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'rb1',
			allocationPlan: makeSmallAllocationPlan('pb1', 50 * MIB, { ceilings: ceiling }),
			replacesResident: ha2,
		});
		expect(rb1.ok).toBe(true);
		if (!rb1.ok) return;
		expect(
			storeB.commitRange(rb1.handle, [
				makeClosedRoot({ plan, ordinal: 0, events: [{ eventId: 'b0', u: 0.25, v: 0.25, power: 30 }] }),
			]).ok,
		).toBe(true);
		expect(storeA.isReleased()).toBe(true);
		expect(ownership.isResidentLive(ha2)).toBe(false);
		expect(storeB.isReleased()).toBe(false);
		expect(ownership.getStatus().peakResidentBytes.cpu).toBe(50 * MIB);
		const retiredA = storeA.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(retiredA.status).toBe('unavailable');
		if (retiredA.status === 'unavailable') expect(retiredA.reason).toBe('store-released');

		// 5. Replacing a retained snapshot via replacesResident retires that snapshot while keeping storeB live.
		const snapB = storeB.tryCreateReadSnapshot(
			makeSmallAllocationPlan('psnapB', 20 * MIB, { ceilings: ceiling }),
		);
		expect(snapB.ok).toBe(true);
		if (!snapB.ok) return;
		const rb2 = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 1,
			count: 1,
			attemptId: 'rb2',
			allocationPlan: makeSmallAllocationPlan('pb2', 20 * MIB, { ceilings: ceiling }),
			replacesResident: snapB.residentHandle,
		});
		expect(rb2.ok).toBe(true);
		if (!rb2.ok) return;
		expect(storeB.commitRange(rb2.handle, [makeClosedRoot({ plan, ordinal: 1, events: [] })]).ok).toBe(true);
		expect(snapB.reader.isReleased()).toBe(true);
		expect(storeB.isReleased()).toBe(false);
	});
});

describe('Qualification Failure 2 · Sampling-design completeness (raw.sources)', () => {
	it('reports pending when any declared replicate has zero launches, preserves partial estimation, and admits measured-zero only when design is complete', () => {
		const snap = makeSnapshot();
		const domain = makeWorkedExampleDomain(snap);
		const twoRepPlan = makeSamplingPlan(snap, {
			sourceId: 'A',
			baseGain: 1,
			replicates: [
				{ replicateId: 'rep-0', randomizationId: 'rand-0' },
				{ replicateId: 'rep-1', randomizationId: 'rand-1' },
			],
			plannedIntervals: [
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-0',
					firstOrdinal: 0,
					count: 16,
					samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
				},
				{
					replicateId: 'rep-1',
					sequenceId: 'seq-0',
					firstOrdinal: 0,
					count: 16,
					samplingLaw: { kind: 'iid', lawKey: 'iid-v1' },
				},
			],
		});
		const planB = makeSamplingPlan(snap, { sourceId: 'B', baseGain: 1 });
		const ownership = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [twoRepPlan, planB],
		});

		// 1. Exact failure witness: rep-0 completes 2 misses, rep-1 has 0 committed launches -> MUST be pending!
		const r0 = ownership.reserveRange({
			snapshot: snap,
			plan: twoRepPlan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 2,
			attemptId: 'att-r0',
			allocationPlan: makeSmallAllocationPlan('pr0'),
		});
		expect(r0.ok).toBe(true);
		if (!r0.ok) return;
		expect(
			store.commitRange(r0.handle, [
				makeClosedRoot({ plan: twoRepPlan, replicateId: 'rep-0', ordinal: 0, events: [] }),
				makeClosedRoot({ plan: twoRepPlan, replicateId: 'rep-0', ordinal: 1, events: [] }),
			]).ok,
		).toBe(true);

		const leafPending = store.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: ['A'],
			gains: { A: 1 },
		});
		expect(leafPending.status).toBe('pending');
		if (leafPending.status === 'pending') {
			expect(leafPending.pendingSourceIds).toEqual(['A']);
			expect(leafPending.missingReplicates).toEqual([{ sourceId: 'A', replicateId: 'rep-1' }]);
		}

		const integralPending = store.readDomainIntegral({
			functional: { kind: 'power' },
			sourceFilter: ['A'],
			gains: { A: 1 },
		});
		expect(integralPending.status).toBe('pending');
		if (integralPending.status === 'pending') {
			expect(integralPending.pendingSourceIds).toEqual(['A']);
			expect(integralPending.missingReplicates).toEqual([{ sourceId: 'A', replicateId: 'rep-1' }]);
		}

		// 2. Completing rep-1 with 2 misses (still only 2 of 16 planned ordinals per replicate!) yields
		//    legitimate partial/progressive estimation AND genuine measured-zero.
		const r1 = ownership.reserveRange({
			snapshot: snap,
			plan: twoRepPlan,
			replicateId: 'rep-1',
			firstOrdinal: 0,
			count: 2,
			attemptId: 'att-r1',
			allocationPlan: makeSmallAllocationPlan('pr1'),
		});
		expect(r1.ok).toBe(true);
		if (!r1.ok) return;
		expect(
			store.commitRange(r1.handle, [
				makeClosedRoot({ plan: twoRepPlan, replicateId: 'rep-1', ordinal: 0, events: [] }),
				makeClosedRoot({ plan: twoRepPlan, replicateId: 'rep-1', ordinal: 1, events: [] }),
			]).ok,
		).toBe(true);

		// Source B has 0 launches, but with gains.B === 0 it does NOT block source A.
		const measuredZero = store.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1, B: 0 },
		});
		expect(measuredZero.status).toBe('measured');
		if (measuredZero.status === 'measured') {
			expect(measuredZero.isSampledZero).toBe(true);
			expect(measuredZero.combinedDensity).toEqual([0]);
			const cov = measuredZero.sourceContributions[0]!.integratedFluxCovarianceBase;
			expect(cov.ok).toBe(true);
			if (cov.ok) expect(cov.upperTriangle[0]).toBe(0);
		}

		// 3. All-zero gain mask MUST NOT report isSampledZero: true.
		const maskedZero = store.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: ['A'],
			gains: { A: 0 },
		});
		expect(maskedZero.status).toBe('measured');
		if (maskedZero.status === 'measured') expect(maskedZero.isSampledZero).toBe(false);

		// 4. Positive hits on rep-0 alone with missing rep-1 also stays pending.
		const ownPos = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);
		const storePos = createRawMeasureStore({
			domain,
			ownership: ownPos,
			basisLayout: scalarPowerBasis(),
			plans: [twoRepPlan],
		});
		const rp0 = ownPos.reserveRange({
			snapshot: snap,
			plan: twoRepPlan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 2,
			attemptId: 'pos-0',
			allocationPlan: makeSmallAllocationPlan('ppos0'),
		});
		if (rp0.ok) {
			storePos.commitRange(rp0.handle, [
				makeClosedRoot({
					plan: twoRepPlan,
					replicateId: 'rep-0',
					ordinal: 0,
					events: [{ eventId: 'h0', u: 0.25, v: 0.25, power: 10 }],
				}),
				makeClosedRoot({
					plan: twoRepPlan,
					replicateId: 'rep-0',
					ordinal: 1,
					events: [{ eventId: 'h1', u: 0.25, v: 0.25, power: 14 }],
				}),
			]);
		}
		const posPending = storePos.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(posPending.status).toBe('pending');
	});
});

describe('Unresolved Observation 1 · surface.bound (generation-bound lookup & stale partition)', () => {
	it('rejects stale partition generations across domain validation, lookup, reads, and store construction', () => {
		const snap1 = makeSnapshot({
			epoch: { project: 'proj-sb', source: 1, assets: 1, acceptance: 1 },
		});
		const snap2 = makeSnapshot({
			epoch: { project: 'proj-sb', source: 2, assets: 1, acceptance: 2 },
		});

		// 1. Partition bound to snap1 is refused against snap2 by validateDomainPartition / createAcceptedDomain.
		const domain1 = makeWorkedExampleDomain(snap1);
		const stalePartition: DomainPartition = {
			identityVersion: G4_IDENTITY_VERSION,
			partitionGeneration: 'part-gen-1',
			snapshotKey: acceptedSnapshotKey(snap1),
			coverageRevision: snap1.coverage.revision,
			contactRevision: snap1.coverage.contactRevision,
			leaves: [
				{
					leafId: 'leaf-1',
					domainKey: 'dom-a',
					occurrencePath: '/floor',
					meshRevision: 'mesh-v1',
					side: 'front',
					component: 'comp-main',
					chart: { kind: 's1-chart', chartId: 'chart-0' },
					bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
					geometricAreaM2: 1,
					coveredAreaM2: 1,
					supportErrorM2: 0,
					coverageStatus: 'supported',
				},
			],
		};
		const valIssues = validateDomainPartition(stalePartition, snap2);
		expect(valIssues.map((i) => i.code)).toContain('snapshot-key-mismatch');
		expect(() => createAcceptedDomain(snap2, stalePartition)).toThrow();

		// 2. Generation-bound lookup on AcceptedDomain.
		expect(domain1.resolveLeaf('leaf-1', 'part-gen-1').ok).toBe(true);
		const staleLeafRes = domain1.resolveLeaf('leaf-1', 'part-gen-0');
		expect(staleLeafRes.ok).toBe(false);
		if (!staleLeafRes.ok) expect(staleLeafRes.reason).toBe('stale-partition-generation');

		const addr = makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.25, v: 0.25 } });
		expect(domain1.resolvePoint(addr, 'dom-a', 'part-gen-1').ok).toBe(true);
		const stalePointRes = domain1.resolvePoint(addr, 'dom-a', 'part-gen-0');
		expect(stalePointRes.ok).toBe(false);
		if (!stalePointRes.ok) expect(stalePointRes.reason).toBe('stale-partition-generation');

		// 3. Generation-bound reads on RawMeasureStore (leaf, address, domain integral).
		const plan1 = makeSamplingPlan(snap1, { sourceId: 'A', baseGain: 1 });
		const ownership = createOwnershipLedger(snap1, HALL_TRIAL_CEILINGS);
		const store1 = createRawMeasureStore({
			domain: domain1,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan1],
		});
		const r1 = ownership.reserveRange({
			snapshot: snap1,
			plan: plan1,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'sb-1',
			allocationPlan: makeSmallAllocationPlan('psb1'),
		});
		if (r1.ok) {
			store1.commitRange(r1.handle, [
				makeClosedRoot({ plan: plan1, ordinal: 0, events: [{ eventId: 's0', u: 0.25, v: 0.25, power: 4 }] }),
			]);
		}
		const staleLeafRead = store1.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1', expectedPartitionGeneration: 'part-gen-0' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(staleLeafRead.status).toBe('unavailable');
		if (staleLeafRead.status === 'unavailable')
			expect(staleLeafRead.reason).toBe('stale-partition-generation');

		const staleAddrRead = store1.readRawMeasure({
			support: { kind: 'address', address: addr, domainKey: 'dom-a', expectedPartitionGeneration: 'part-gen-0' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(staleAddrRead.status).toBe('unavailable');
		if (staleAddrRead.status === 'unavailable')
			expect(staleAddrRead.reason).toBe('stale-partition-generation');

		const staleIntegral = store1.readDomainIntegral({
			expectedPartitionGeneration: 'part-gen-0',
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(staleIntegral.status).toBe('unavailable');
		if (staleIntegral.status === 'unavailable')
			expect(staleIntegral.reason).toBe('stale-partition-generation');

		const matchedIntegral = store1.readDomainIntegral({
			expectedPartitionGeneration: 'part-gen-1',
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(matchedIntegral.status).toBe('measured');

		// 4. Advancing snapshot rejects stale domain in createRawMeasureStore and stale live reads.
		ownership.advanceSnapshot(snap2);
		expect(() =>
			createRawMeasureStore({
				domain: domain1,
				ownership,
				basisLayout: scalarPowerBasis(),
				plans: [plan1],
			}),
		).toThrow(/stale/i);
		const staleLiveRead = store1.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(staleLiveRead.status).toBe('unavailable');
		if (staleLiveRead.status === 'unavailable') expect(staleLiveRead.reason).toBe('stale-snapshot');
	});
});

describe('Unresolved Observation 2 · raw.zero (pilot/provisional vs measured-zero classification)', () => {
	it('never conflates pilot plans or bounded truncated provisional roots with measured sampled-zero', () => {
		const snap = makeSnapshot();
		const domain = makeWorkedExampleDomain(snap);
		const ownership = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);

		// 1. Pilot/training plans cannot enter RawMeasureStore.
		for (const purpose of ['discovery', 'split-a', 'split-b', 'training'] as const) {
			const pilotPlan = makeSamplingPlan(snap, { sourceId: 'P', purpose, baseGain: 1 });
			expect(() =>
				createRawMeasureStore({
					domain,
					ownership,
					basisLayout: scalarPowerBasis(),
					plans: [pilotPlan],
				}),
			).toThrow(/Non-estimation purpose/);
		}

		// 2. Bounded truncated zero-deposit root is provisional (NOT measured-zero!).
		const plan = makeSamplingPlan(snap, { sourceId: 'A', baseGain: 1 });
		const strictStore = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});
		const provisionalStore = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
			allowBoundedTruncation: true,
		});

		const baseMiss = makeClosedRoot({ plan, ordinal: 0, events: [] });
		const truncatedRoot = {
			...baseMiss,
			descendants: [{ ...baseMiss.descendants[0]!, outcome: 'truncated' as const }],
			sink: [
				{
					eventId: 'trunc-A-0',
					historyId: 'h-launch',
					payload: { kind: 'no-deposit' as const, outcome: 'truncated' as const, omittedMassBound: 0.25 },
				},
			],
		};

		const rStrict = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'rz-strict',
			allocationPlan: makeSmallAllocationPlan('prz-s'),
		});
		expect(rStrict.ok).toBe(true);
		if (!rStrict.ok) return;
		const rejectedTrunc = strictStore.commitRange(rStrict.handle, [truncatedRoot]);
		expect(rejectedTrunc.ok).toBe(false);
		if (!rejectedTrunc.ok)
			expect(rejectedTrunc.issues?.map((i) => i.code)).toContain('truncated-outside-bounded-estimator');

		// Commit same reservation into provisionalStore (reservation was NOT consumed by failed commit!).
		const admittedTrunc = provisionalStore.commitRange(rStrict.handle, [truncatedRoot]);
		expect(admittedTrunc.ok).toBe(true);
		if (admittedTrunc.ok) expect(admittedTrunc.quality).toBe('provisional');

		// Default read refuses provisional data.
		const refusedRead = provisionalStore.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(refusedRead.status).toBe('unavailable');
		if (refusedRead.status === 'unavailable')
			expect(refusedRead.reason).toBe('provisional-not-permitted');

		// Explicit allowProvisional returns status: 'provisional' with isSampledZero === false!
		const provLeaf = provisionalStore.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
			allowProvisional: true,
		});
		expect(provLeaf.status).toBe('provisional');
		if (provLeaf.status === 'provisional') {
			expect(provLeaf.isSampledZero).toBe(false);
			expect(provLeaf.omittedMassBound).toBeCloseTo(0.25, 12);
			expect(provLeaf.combinedDensity).toEqual([0]);
		}

		const provIntegral = provisionalStore.readDomainIntegral({
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
			allowProvisional: true,
		});
		expect(provIntegral.status).toBe('provisional');
		if (provIntegral.status === 'provisional') {
			expect(provIntegral.isSampledZero).toBe(false);
			expect(provIntegral.omittedMassBound).toBeCloseTo(0.25, 12);
		}

		// 3. Exact untruncated miss root returns status: 'measured', isSampledZero: true, omittedMassBound: 0.
		const rExact = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 'rz-exact',
			allocationPlan: makeSmallAllocationPlan('prz-e'),
		});
		expect(rExact.ok).toBe(true);
		if (!rExact.ok) return;
		expect(strictStore.commitRange(rExact.handle, [makeClosedRoot({ plan, ordinal: 0, events: [] })]).ok).toBe(
			true,
		);
		const exactZero = strictStore.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(exactZero.status).toBe('measured');
		if (exactZero.status === 'measured') {
			expect(exactZero.isSampledZero).toBe(true);
			expect(exactZero.omittedMassBound).toBe(0);
		}
	});
});

describe('Unresolved Observation 3 · raw.epoch (independently frozen estimation vs self-fitted)', () => {
	it('enforces independent frozen proposal epochs/origins for estimation and verifies proposalOrigin in replay', () => {
		const snap = makeSnapshot();
		const domain = makeWorkedExampleDomain(snap);
		const ownership = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);

		// 1. Valid independently frozen pilot proposal origin enters estimation and passes replay verification.
		const frozenPlan = makeSamplingPlan(snap, {
			sourceId: 'A',
			baseGain: 1,
			measurementEpoch: 'meas-est-1',
			proposalEpoch: 'prop-frozen-1',
			designEpoch: 'design-est-1',
			replicates: [{ replicateId: 'rep-0', randomizationId: 'rand-est-0' }],
			proposalOrigin: {
				kind: 'frozen-pilot',
				pilotPurpose: 'training',
				pilotMeasurementEpoch: 'meas-pilot-0',
				pilotDesignEpoch: 'design-pilot-0',
				pilotRandomizationIds: ['rand-pilot-0'],
			},
		});
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [frozenPlan],
		});
		const r0 = ownership.reserveRange({
			snapshot: snap,
			plan: frozenPlan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 1,
			attemptId: 're-1',
			allocationPlan: makeSmallAllocationPlan('pre1'),
		});
		expect(r0.ok).toBe(true);
		if (!r0.ok) return;
		expect(store.commitRange(r0.handle, [makeClosedRoot({ plan: frozenPlan, ordinal: 0, events: [] })]).ok).toBe(
			true,
		);
		const replay = store.deriveReplayMetadata('A');
		expect(replay.ok).toBe(true);
		if (!replay.ok) return;
		const intervals = store.getCommittedCounts().committedIntervals;
		expect(verifyReplayMetadata(replay.value, frozenPlan, intervals)).toEqual([]);

		// Tampered proposalOrigin in replay metadata is rejected.
		const tamperedIssues = verifyReplayMetadata(
			{ ...replay.value, proposalOrigin: { kind: 'analytic-fixed' } },
			frozenPlan,
			intervals,
		);
		expect(tamperedIssues.map((i) => i.code)).toContain('replay-proposal-origin-mismatch');

		// 2. Estimation plan with proposalEpoch === measurementEpoch is rejected.
		const baseSpec = frozenPlan.getSpec();
		const collidingEpoch = readSamplingPlanSpec({
			...baseSpec,
			proposalEpoch: baseSpec.measurementEpoch,
		});
		expect(collidingEpoch.ok).toBe(false);
		if (!collidingEpoch.ok)
			expect(collidingEpoch.issues.map((i) => i.code)).toContain(
				'proposal-epoch-collides-with-measurement-epoch',
			);

		// 3. Estimation plan with in-sample-fitted proposalOrigin is rejected.
		const inSample = readSamplingPlanSpec({
			...baseSpec,
			proposalOrigin: { kind: 'in-sample-fitted', fittedMeasurementEpoch: baseSpec.measurementEpoch },
		});
		expect(inSample.ok).toBe(false);
		if (!inSample.ok)
			expect(inSample.issues.map((i) => i.code)).toContain('self-fitted-estimation-epoch');

		// 4. Frozen pilot sharing measurementEpoch, designEpoch, or randomizationId is rejected.
		const sharedMeas = readSamplingPlanSpec({
			...baseSpec,
			proposalOrigin: {
				kind: 'frozen-pilot',
				pilotPurpose: 'discovery',
				pilotMeasurementEpoch: baseSpec.measurementEpoch,
				pilotDesignEpoch: 'design-pilot-0',
				pilotRandomizationIds: ['rand-pilot-0'],
			},
		});
		expect(sharedMeas.ok).toBe(false);
		if (!sharedMeas.ok)
			expect(sharedMeas.issues.map((i) => i.code)).toContain('self-fitted-estimation-epoch');

		const sharedDesign = readSamplingPlanSpec({
			...baseSpec,
			proposalOrigin: {
				kind: 'frozen-pilot',
				pilotPurpose: 'discovery',
				pilotMeasurementEpoch: 'meas-pilot-0',
				pilotDesignEpoch: baseSpec.designEpoch,
				pilotRandomizationIds: ['rand-pilot-0'],
			},
		});
		expect(sharedDesign.ok).toBe(false);
		if (!sharedDesign.ok)
			expect(sharedDesign.issues.map((i) => i.code)).toContain('shared-pilot-design-epoch');

		const sharedRand = readSamplingPlanSpec({
			...baseSpec,
			proposalOrigin: {
				kind: 'frozen-pilot',
				pilotPurpose: 'discovery',
				pilotMeasurementEpoch: 'meas-pilot-0',
				pilotDesignEpoch: 'design-pilot-0',
				pilotRandomizationIds: ['rand-est-0'],
			},
		});
		expect(sharedRand.ok).toBe(false);
		if (!sharedRand.ok)
			expect(sharedRand.issues.map((i) => i.code)).toContain('shared-pilot-randomization');

		// 5. Positive control: a pilot/training plan MAY fit in-sample (same proposalEpoch/measurementEpoch),
		//    and is still blocked from entering RawMeasureStore.
		const pilotSelfFit = readSamplingPlanSpec({
			...baseSpec,
			purpose: 'training',
			proposalEpoch: baseSpec.measurementEpoch,
			proposalOrigin: { kind: 'in-sample-fitted', fittedMeasurementEpoch: baseSpec.measurementEpoch },
		});
		expect(pilotSelfFit.ok).toBe(true);
	});
});
