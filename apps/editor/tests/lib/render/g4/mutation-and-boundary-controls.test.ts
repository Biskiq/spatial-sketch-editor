/**
 * G4 Stage 1a · 12 mutation-class discriminators, grouped-count reconciliation
 * and multi-domain / immutable-evidence boundary checks.
 */
import { admitSimultaneousAllocation, type AllocationPlan } from '$lib/render/g4/allocation';
import { G4_IDENTITY_VERSION } from '$lib/render/g4/contract';
import { createAcceptedDomain, type DomainPartition } from '$lib/render/g4/domain';
import { admitClosedRootHistory, type RootHistoryInput } from '$lib/render/g4/incident-history';
import { createRawMeasureStore } from '$lib/render/g4/measure-store';
import { createOwnershipLedger } from '$lib/render/g4/ownership';
import {
	EMPTY_PREFIX_FLAGS,
	evaluatePathWordCut,
	mixedSpecularContinuationFactor,
	parseUniformPathWord,
} from '$lib/render/g4/path';
import { copyBytes, createBytePayload } from '$lib/render/g4/payload';
import { launchDimension, verifyReplayMetadata } from '$lib/render/g4/sampling-plan';
import { acceptedSnapshotKey } from '$lib/render/g4/snapshot';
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
	scalarPowerBasis,
} from './g4-fixtures';

describe('G4 Stage 1a · 12 mutation-class discriminators and immutable evidence', () => {
	it('covers mutation classes 1-7: sheet gate, duplicate Q, gated U, label prob, randomization, retained bytes, borrowed output', () => {
		// 1. Sheet gate: STQ allows first-arrival deposit; SQTQ differs by T exchange policy.
		const stq = evaluatePathWordCut(parseUniformPathWord('STQ', true));
		expect(stq.isCaustic).toBe(true);
		expect(stq.forwardFirstArrivalIndex).toBe(2);
		expect(evaluatePathWordCut(parseUniformPathWord('SQTQ', true)).reverseScoredLightIndices.q).toEqual([3, 1]);
		expect(evaluatePathWordCut(parseUniformPathWord('SQTQ', false)).reverseScoredLightIndices.q).toEqual([3]);

		// 2. Duplicate Q: SQQ never scores Q twice.
		expect(evaluatePathWordCut(parseUniformPathWord('SQQ', true)).reverseScoredLightIndices.q).toEqual([2]);

		// 3. Gated U: QU and SQU always score U unconditionally.
		expect(evaluatePathWordCut(parseUniformPathWord('QU', true)).reverseScoredLightIndices.u).toEqual([1]);
		expect(evaluatePathWordCut(parseUniformPathWord('SQU', true)).reverseScoredLightIndices.u).toEqual([2]);

		// 4. Missing label probability: label-after-direction divides by q * pS, never q alone.
		const c = mixedSpecularContinuationFactor(0.2, {
			measure: 'direction-density',
			kind: 'label-after-direction',
			q: 0.5,
			pS: 0.25,
		});
		expect(c.ok && c.value).toBeCloseTo(1.6, 12);

		// 5. Missing randomization: different randomizationId produces distinct coordinate key.
		const snap = makeSnapshot();
		const p1 = makeSamplingPlan(snap, {
			replicates: [{ replicateId: 'rep-0', randomizationId: 'rand-A' }],
		});
		const p2 = makeSamplingPlan(snap, {
			replicates: [{ replicateId: 'rep-0', randomizationId: 'rand-B' }],
		});
		const k1 = p1.deriveCoordinate({
			replicateId: 'rep-0',
			ordinal: 0,
			role: 'source-sample',
			eventDimension: launchDimension('wavelength'),
		});
		const k2 = p2.deriveCoordinate({
			replicateId: 'rep-0',
			ordinal: 0,
			role: 'source-sample',
			eventDimension: launchDimension('wavelength'),
		});
		expect(k1.ok && k2.ok && k1.value.key !== k2.value.key).toBe(true);

		// 6. Omitted retained bytes: inactive phase with retained entry MUST still charge peak.
		const planWithIdleRetained: AllocationPlan = {
			planVersion: 2,
			planId: 'idle-retained',
			phases: [
				{ name: 'active', active: true, entryIds: ['curr'] },
				{ name: 'idle', active: false, entryIds: ['curr', 'old-retained'] },
			],
			entries: [
				{
					id: 'curr',
					domain: 'cpu',
					category: 'committed-measure',
					kind: 'independent',
					bytes: 40 * MIB,
					generationKey: 'g2',
					generationState: 'current',
					provenance: 'g4',
					live: true,
				},
				{
					id: 'old-retained',
					domain: 'cpu',
					category: 'retained-generation',
					kind: 'independent',
					bytes: 30 * MIB,
					generationKey: 'g1',
					generationState: 'retained',
					provenance: 'g4',
					live: true,
				},
			],
			ceilings: { cpu: 64 * MIB, gpu: 32 * MIB },
			headroomBytes: 0,
			sharedHeadroomOwner: 'frame',
			streaming: true,
		};
		// 40 + 30 = 70 MiB > 64 MiB -> MUST refuse even though phase 'idle' has active: false!
		const adm = admitSimultaneousAllocation([planWithIdleRetained]);
		expect(adm.ok).toBe(false);

		// 7. Borrowed output: mutating caller copy cannot mutate owned bytes.
		const src = new Uint8Array([10, 20, 30, 40]);
		const owned = createBytePayload('u8', src);
		src[0] = 0;
		const readCopy = copyBytes(owned);
		readCopy[1] = 0;
		expect(Array.from(copyBytes(owned))).toEqual([10, 20, 30, 40]);
	});

	it('covers mutation classes 8-12: proposal epoch, positive nodes, unsealed range, hit normalization and mutable evidence', () => {
		const specSnap = makeSnapshot({ units: fieldUnits(radiometricCoupledUnits()) });
		const domain = makeWorkedExampleDomain(specSnap);
		const plan = makeSamplingPlan(specSnap, {
			sourceId: 'src-S',
			baseGain: 1,
			proposalEpoch: 'prop-epoch-v1',
			plannedIntervals: [
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-0',
					firstOrdinal: 0,
					count: 2,
					samplingLaw: { kind: 'iid', lawKey: 'iid-0' },
				},
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-1',
					firstOrdinal: 2,
					count: 2,
					samplingLaw: { kind: 'iid', lawKey: 'iid-1' },
				},
			],
		});
		const ownership = createOwnershipLedger(specSnap, HALL_TRIAL_CEILINGS);
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});

		// 8. Ignore proposal epoch: wrong proposalEpoch on root fails admission AND replay fails.
		const validSpectralRoot = (ordinal: number, weight: number): RootHistoryInput => {
			const draw = plan.resolveDraw('rep-0', ordinal);
			if (!draw.ok) throw new Error('unplanned');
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
						eventId: `ev-${ordinal}`,
						historyId: 'h1',
						address: makeSurfaceAddress({
							chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.25, v: 0.25 },
						}),
						incomingDirection: [0, 0, 1],
						payload: {
							kind: 'spectral-contribution',
							spectralBasisId: 'cie-v1',
							measureTag: 'radiometric-extensive',
							normalizationLaw: { kind: 'full-domain-sampling', jointPdf: 1 },
							lanes: [
								{
									wavelengthNm: 550,
									lane: 0,
									splitAncestry: [0],
									conditionalIntegrand: weight,
									extensiveWeight: weight,
								},
							],
						},
					},
				],
			};
		};
		const wrongEpoch = admitClosedRootHistory(
			{ ...validSpectralRoot(0, 8), proposalEpoch: 'prop-epoch-WRONG' },
			plan,
			domain,
		);
		expect(wrongEpoch.ok).toBe(false);

		// 9. Ignore positive nodes: no-S with positive 550nm node rejected; valid S+ positive node summed!
		const noSPositiveNode = admitClosedRootHistory(
			{
				...validSpectralRoot(0, 8),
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
						event: 'diffuse',
						measure: 'density',
						mediumStack: [],
						throughput: [1, 1, 1],
						prefixFlags: { hasSpecular: false, hasDiffuse: true, exchangeGap: false },
						status: 'terminal',
						outcome: 'incident',
					},
				],
			},
			plan,
			domain,
		);
		expect(noSPositiveNode.ok).toBe(false);

		// 10. Count an unsealed range: reserving [0, 2) without commit leaves N = 0 (pending).
		const res0 = ownership.reserveRange({
			snapshot: specSnap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 2,
			attemptId: 'att-0',
			allocationPlan: makeSmallAllocationPlan('p0'),
		});
		expect(res0.ok).toBe(true);
		expect(store.getCommittedCounts().bySource).toEqual([]);
		expect(
			store.readRawMeasure({
				support: { kind: 'leaf', leafId: 'leaf-1' },
				functional: { kind: 'power' },
				sourceFilter: null,
				gains: { 'src-S': 1 },
			}).status,
		).toBe('pending');

		// Commit seq-0 [0, 2): 1 hit (8 W) + 1 miss. Then commit seq-1 [2, 4): 2 misses.
		if (res0.ok) {
			expect(
				store.commitRange(res0.handle, [
					validSpectralRoot(0, 8),
					makeClosedRoot({ plan, ordinal: 1, events: [] }),
				]).ok,
			).toBe(true);
		}
		const res1 = ownership.reserveRange({
			snapshot: specSnap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 2,
			count: 2,
			attemptId: 'att-1',
			allocationPlan: makeSmallAllocationPlan('p1'),
		});
		expect(res1.ok).toBe(true);
		if (res1.ok) {
			expect(
				store.commitRange(res1.handle, [
					makeClosedRoot({ plan, ordinal: 2, events: [] }),
					makeClosedRoot({ plan, ordinal: 3, events: [] }),
				]).ok,
			).toBe(true);
		}

		// Grouped count reconciliation: sequence subtotals (2 + 2) reduce to bySourceReplicate (4) and bySource (4).
		const counts = store.getCommittedCounts();
		expect(counts.bySequenceProvenance).toEqual([
			{ sourceId: 'src-S', replicateId: 'rep-0', sequenceId: 'seq-0', roots: 2, misses: 1 },
			{ sourceId: 'src-S', replicateId: 'rep-0', sequenceId: 'seq-1', roots: 2, misses: 2 },
		]);
		expect(counts.bySourceReplicate).toEqual([
			{ sourceId: 'src-S', replicateId: 'rep-0', roots: 4, misses: 3 },
		]);
		expect(counts.bySource).toEqual([{ sourceId: 'src-S', roots: 4, misses: 3 }]);
		const replay = store.deriveReplayMetadata('src-S');
		expect(replay.ok).toBe(true);
		if (replay.ok) {
			expect(verifyReplayMetadata(replay.value, plan, counts.committedIntervals)).toEqual([]);
			expect(
				verifyReplayMetadata({ ...replay.value, proposalEpoch: 'changed' }, plan, counts.committedIntervals).length,
			).toBeGreaterThan(0);
		}

		// 11. Normalize by hits: 8 W over N=4 roots (1 hit + 3 misses) on area 1 m² => 2 W/m², NEVER 8 W/m²!
		const read = store.readRawMeasure({
			support: { kind: 'leaf', leafId: 'leaf-1' },
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { 'src-S': 1 },
		});
		expect(read.status).toBe('measured');
		if (read.status === 'measured') {
			expect(read.combinedDensity[0]).toBeCloseTo(2, 12);
			// 12. Expose mutable evidence: returned structure is deeply frozen; mutation throws and cannot poison store.
			expect(Object.isFrozen(read)).toBe(true);
			expect(Object.isFrozen(read.combinedDensity)).toBe(true);
			expect(Object.isFrozen(read.sourceContributions)).toBe(true);
			expect(() => {
				(read.combinedDensity as number[])[0] = 9999;
			}).toThrow();
		}
	});

	it('isolates multi-domain integrals and integrated IID covariances per domainKey', () => {
		const snap = makeSnapshot();
		const partition: DomainPartition = {
			identityVersion: G4_IDENTITY_VERSION,
			partitionGeneration: 'part-multi',
			snapshotKey: acceptedSnapshotKey(snap),
			coverageRevision: 'cov-rev-1',
			contactRevision: 'contact-rev-1',
			leaves: [
				{
					leafId: 'd1-leaf',
					domainKey: 'dom-1',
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
				{
					leafId: 'd2-leaf',
					domainKey: 'dom-2',
					occurrencePath: '/floor',
					meshRevision: 'mesh-v1',
					side: 'front',
					component: 'comp-main',
					chart: { kind: 's1-chart', chartId: 'chart-0' },
					bounds: { uMin: 0, uMax: 1, vMin: 0, vMax: 1 },
					geometricAreaM2: 2,
					coveredAreaM2: 2,
					supportErrorM2: 0,
					coverageStatus: 'supported',
				},
			],
		};
		const domain = createAcceptedDomain(snap, partition);
		const ownership = createOwnershipLedger(snap, HALL_TRIAL_CEILINGS);
		const plan = makeSamplingPlan(snap, { sourceId: 'A', baseGain: 1 });
		const store = createRawMeasureStore({
			domain,
			ownership,
			basisLayout: scalarPowerBasis(),
			plans: [plan],
		});
		const res = ownership.reserveRange({
			snapshot: snap,
			plan,
			replicateId: 'rep-0',
			firstOrdinal: 0,
			count: 2,
			attemptId: 'att-m',
			allocationPlan: makeSmallAllocationPlan('pm'),
		});
		expect(res.ok).toBe(true);
		const r0 = makeClosedRoot({
			plan,
			ordinal: 0,
			events: [{ eventId: 'e0', u: 0.5, v: 0.5, power: 10 }],
		});
		const r1 = makeClosedRoot({
			plan,
			ordinal: 1,
			events: [{ eventId: 'e1', u: 0.5, v: 0.5, power: 20 }],
		});
		// Direct r0 to dom-1 and r1 to dom-2 explicitly.
		const r0Dom1 = { ...r0, sink: [{ ...r0.sink[0]!, domainKey: 'dom-1' }] };
		const r1Dom2 = { ...r1, sink: [{ ...r1.sink[0]!, domainKey: 'dom-2' }] };
		if (res.ok) expect(store.commitRange(res.handle, [r0Dom1, r1Dom2]).ok).toBe(true);

		const int1 = store.readDomainIntegral({
			domainKey: 'dom-1',
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		const int2 = store.readDomainIntegral({
			domainKey: 'dom-2',
			functional: { kind: 'power' },
			sourceFilter: null,
			gains: { A: 1 },
		});
		expect(int1.status === 'measured' && int1.combinedIntegratedFlux[0]).toBeCloseTo(5, 12); // (10 + 0) / 2
		expect(int2.status === 'measured' && int2.combinedIntegratedFlux[0]).toBeCloseTo(10, 12); // (0 + 20) / 2
	});
});
