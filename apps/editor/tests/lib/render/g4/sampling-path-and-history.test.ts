import { freezeContract, G4_IDENTITY_VERSION } from '$lib/render/g4/contract';
import {
	admitClosedRootHistory,
	computeSensorLedgerPower,
	evaluateExclusiveLedger,
	type RootHistoryInput,
} from '$lib/render/g4/incident-history';
import {
	normalizeDiscreteQuadratureNode,
	normalizeFullDomainSample,
	normalizeSelectedStratumSample,
	normalizeStratifiedBundle,
	validateSinkPayload,
} from '$lib/render/g4/incident-quantity';
import {
	advanceForwardPhoton,
	EMPTY_PREFIX_FLAGS,
	evaluatePathWordCut,
	INITIAL_EYE_WALK_STATE,
	initialForwardState,
	MIXED_RESAMPLE_UNTIL_S_SUPPORTED,
	mixedSpecularContinuationFactor,
	parseUniformPathWord,
	stepReverseCut,
	walkReverseCut,
	type ReverseLinkToken,
} from '$lib/render/g4/path';
import {
	bounceDimension,
	launchDimension,
	launchIdentityKey,
	readSamplingPlanSpec,
	samplingPlanKey,
	verifyReplayMetadata,
} from '$lib/render/g4/sampling-plan';
import { describe, expect, it } from 'vitest';
import {
	fieldUnits,
	makeClosedRoot,
	makeSamplingPlan,
	makeSnapshot,
	makeSurfaceAddress,
	makeWorkedExampleDomain,
	radiometricCoupledUnits,
} from './g4-fixtures';

describe('G4 Authority 2: SamplingPlan, launch identity, coordinates and replay verification', () => {
	it('separates draw identity from proposal label while binding proposalEpoch to plan/replay identity', () => {
		const snapshot = makeSnapshot();
		const plan1 = makeSamplingPlan(snapshot, { proposalEpoch: 'prop-epoch-1' });
		const plan2 = makeSamplingPlan(snapshot, { proposalEpoch: 'prop-epoch-2' });

		// Proposal epoch changes plan key and random coordinate key.
		expect(plan1.planKey).not.toBe(plan2.planKey);
		expect(samplingPlanKey(plan1.getSpec())).not.toBe(samplingPlanKey(plan2.getSpec()));

		const c1 = plan1.deriveCoordinate({
			replicateId: 'rep-0',
			ordinal: 3,
			role: 'source-sample',
			eventDimension: launchDimension('wavelength'),
		});
		const c2 = plan2.deriveCoordinate({
			replicateId: 'rep-0',
			ordinal: 3,
			role: 'source-sample',
			eventDimension: launchDimension('wavelength'),
		});
		expect(c1.ok && c2.ok && c1.value.key !== c2.value.key).toBe(true);

		// Launch identity is strictly (measurementEpoch, sourceId, replicateId, ordinal).
		const kA = launchIdentityKey({
			measurementEpoch: 'epoch-1',
			sourceId: 'src-A',
			replicateId: 'rep-0',
			ordinal: 3,
		});
		const d1 = plan1.resolveDraw('rep-0', 3);
		expect(d1.ok && d1.value.launchKey).toBe(kA);

		// Changing randomizationId changes the derived coordinate key.
		const planAltRand = makeSamplingPlan(snapshot, {
			replicates: [{ replicateId: 'rep-0', randomizationId: 'rand-other' }],
		});
		const cRand = planAltRand.deriveCoordinate({
			replicateId: 'rep-0',
			ordinal: 3,
			role: 'source-sample',
			eventDimension: launchDimension('wavelength'),
		});
		expect(c1.ok && cRand.ok && c1.value.key !== cRand.value.key).toBe(true);

		// Dimension map: launch slots 0..7, bounce b slots 8+8b..15+8b.
		expect(launchDimension('source-position-u')).toBe(0);
		expect(launchDimension('launch-fallback')).toBe(7);
		expect(bounceDimension(0, 'proposal')).toBe(8);
		expect(bounceDimension(2, 'spare')).toBe(31);
	});

	it('rejects overlapping intervals across sequences and safe-integer endpoint overflow', () => {
		const snapshot = makeSnapshot();
		const base = makeSamplingPlan(snapshot).getSpec();
		const overlapping = readSamplingPlanSpec({
			...base,
			plannedIntervals: [
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-0',
					firstOrdinal: 0,
					count: 8,
					samplingLaw: { kind: 'iid', lawKey: 'iid-1' },
				},
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-1',
					firstOrdinal: 7,
					count: 4,
					samplingLaw: { kind: 'iid', lawKey: 'iid-1' },
				},
			],
		});
		expect(overlapping.ok).toBe(false);
		if (!overlapping.ok)
			expect(overlapping.issues.map((i) => i.code)).toContain('overlapping-ordinal-interval');

		const overflow = readSamplingPlanSpec({
			...base,
			plannedIntervals: [
				{
					replicateId: 'rep-0',
					sequenceId: 'seq-0',
					firstOrdinal: Number.MAX_SAFE_INTEGER,
					count: 1,
					samplingLaw: { kind: 'iid', lawKey: 'iid-1' },
				},
			],
		});
		expect(overflow.ok).toBe(false);
		if (!overflow.ok)
			expect(overflow.issues.map((i) => i.code)).toContain('interval-endpoint-overflow');
	});

	it('verifies replay metadata against actual proposalEpoch, proposalKeys, randomization and committed intervals', () => {
		const snapshot = makeSnapshot();
		const plan = makeSamplingPlan(snapshot);
		const spec = plan.getSpec();
		const intervals = [
			{ sourceId: spec.sourceId, replicateId: 'rep-0', sequenceId: 'seq-0', firstOrdinal: 0, count: 4 },
		];
		const meta = {
			identityVersion: spec.identityVersion,
			recipeVersion: spec.recipeVersion,
			dimensionMapVersion: spec.dimensionMapVersion,
			branchMapVersion: spec.branchMapVersion,
			snapshotKey: spec.snapshotKey,
			measurementEpoch: spec.measurementEpoch,
			sourceId: spec.sourceId,
			physicalRecipeKey: spec.physicalRecipeKey,
			samplingRecipeKey: spec.samplingRecipeKey,
			proposalEpoch: spec.proposalEpoch,
			proposalKeys: spec.proposalKeys,
			purpose: spec.purpose,
			designEpoch: spec.designEpoch,
			units: spec.units,
			spectral: spec.units.spectral,
			replicates: spec.replicates,
			committedIntervals: intervals,
		};
		expect(verifyReplayMetadata(meta, plan, intervals)).toEqual([]);
		// Mutating proposalEpoch MUST fail replay verification.
		expect(
			verifyReplayMetadata({ ...meta, proposalEpoch: 'prop-epoch-MUTATED' }, plan, intervals).map(
				(i) => i.code,
			),
		).toContain('replay-proposalEpoch-mismatch');
		// Mutating committed intervals MUST fail replay verification.
		expect(
			verifyReplayMetadata(
				{ ...meta, committedIntervals: [{ ...intervals[0]!, count: 5 }] },
				plan,
				intervals,
			).map((i) => i.code),
		).toContain('replay-committed-intervals-mismatch');
	});
});

describe('G4 path classification, mixed continuation and pure reverse cut', () => {
	it('handles forward incident-before-selection, mixed specular continuation and exact continuation weights', () => {
		expect(MIXED_RESAMPLE_UNTIL_S_SUPPORTED).toBe(false);
		// Worked continuation example from handoff §2C: f_S|cos|=0.2, q=0.5, p_S=0.25 -> 1.6, E=0.4.
		const factor = mixedSpecularContinuationFactor(0.2, {
			measure: 'direction-density',
			kind: 'label-after-direction',
			q: 0.5,
			pS: 0.25,
		});
		expect(factor.ok).toBe(true);
		if (factor.ok) {
			expect(factor.value).toBeCloseTo(1.6, 12);
			expect(0.25 * factor.value).toBeCloseTo(0.4, 12);
		}
		const sOnly = mixedSpecularContinuationFactor(0.2, {
			measure: 'direction-density',
			kind: 's-only-proposal',
			qS: 0.5,
		});
		expect(sOnly.ok && sOnly.value).toBeCloseTo(0.4, 12);
		const discrete = mixedSpecularContinuationFactor(0.8, {
			measure: 'discrete-mass',
			kind: 'discrete-delta',
			probability: 0.5,
		});
		expect(discrete.ok && discrete.value).toBeCloseTo(1.6, 12);

		// Mixed receiver before S never scores; selected S continues.
		const s0 = initialForwardState('h0');
		const beforeS = advanceForwardPhoton(s0, {
			kind: 'mixed-arrival',
			eventId: 'ev-0',
			selected: 'S',
			incidentScore: 10,
			measure: 'density',
		});
		expect(beforeS.ok && beforeS.value.deposits).toEqual([]);
		expect(beforeS.ok && beforeS.value.state.hasSpecular).toBe(true);

		// After S+, arrival at mixed receiver scores ONCE before outgoing selection and S continues under new lineage.
		const afterS = advanceForwardPhoton(beforeS.ok ? beforeS.value.state : s0, {
			kind: 'mixed-arrival',
			eventId: 'ev-1',
			selected: 'S',
			incidentScore: 100,
			measure: 'density',
		});
		expect(afterS.ok).toBe(true);
		if (afterS.ok) {
			expect(afterS.value.deposits).toHaveLength(1);
			expect(afterS.value.deposits[0]!.incidentScore).toBe(100);
			expect(afterS.value.state.alive).toBe(true);
			expect(afterS.value.state.historyId).not.toBe(beforeS.ok ? beforeS.value.state.historyId : '');
			// Re-scoring the same eventId fails.
			const dup = advanceForwardPhoton(afterS.value.state, {
				kind: 'receiver-arrival',
				eventId: 'ev-1',
				incidentScore: 50,
				measure: 'density',
			});
			expect(dup.ok).toBe(false);
		}
	});

	it('preserves per-link T qualification, C identity, ungated U and single Q per run in reverse cut', () => {
		// SQQ: reverse eye walk sees Q (score), then Q (no second score!).
		const sqq = evaluatePathWordCut(parseUniformPathWord('SQQ', true));
		expect(sqq.isCaustic).toBe(true);
		expect(sqq.forwardFirstArrivalIndex).toBe(1);
		expect(sqq.reverseScoredLightIndices.q).toEqual([2]); // eye-side Q only, not duplicate Q!

		// SQTQ under exchange-breaking T vs exchange-preserving T:
		const sqtqBreak = evaluatePathWordCut(parseUniformPathWord('SQTQ', true));
		const sqtqKeep = evaluatePathWordCut(parseUniformPathWord('SQTQ', false));
		expect(sqtqBreak.reverseScoredLightIndices.q).toEqual([3, 1]);
		expect(sqtqKeep.reverseScoredLightIndices.q).toEqual([3]);

		// Mixed per-link T qualification in one word is preserved without lossy projection:
		const mixedT: readonly ReverseLinkToken[] = [
			{ letter: 'S' },
			{ letter: 'Q' },
			{ letter: 'T', breaksExchange: false },
			{ letter: 'Q' },
			{ letter: 'T', breaksExchange: true },
			{ letter: 'Q' },
		];
		const mixedCut = evaluatePathWordCut(mixedT);
		// Eye-to-light: Q(5) scores -> T(4, breaks) sets gap -> Q(3) scores -> T(2, no break) no gap -> Q(1) does NOT score.
		expect(mixedCut.reverseScoredLightIndices.q).toEqual([5, 3]);

		// U is NEVER gated by Q: SQU and QSU score U unconditionally.
		const squ = evaluatePathWordCut(parseUniformPathWord('SQU', true));
		expect(squ.reverseScoredLightIndices.u).toEqual([2]);
		expect(squ.reverseScoredLightIndices.q).toEqual([1]);

		// Identity connector C preserves { allowQ, gap } verbatim.
		const afterQ = stepReverseCut(INITIAL_EYE_WALK_STATE, { letter: 'Q' });
		const afterC = stepReverseCut(afterQ.state, { letter: 'C' });
		expect(afterC.state).toEqual(afterQ.state);
		expect(walkReverseCut([{ letter: 'Q' }, { letter: 'C' }, { letter: 'Q' }]).scoredQIndices).toEqual([0]);

		// STQ / SCTQ: straight sheet T and identity C are transparent to first-arrival eligibility.
		const sctq = evaluatePathWordCut(parseUniformPathWord('SCTQ', true));
		expect(sctq.isCaustic).toBe(true);
		expect(sctq.forwardFirstArrivalIndex).toBe(3);
	});
});

describe('G4 Authority 3: Incident quantity, normalization edge, prefix gate and ledgers', () => {
	it('applies each spectral normalization law once and refuses double-weighting or legacy flags', () => {
		const rawSample = {
			kind: 'unweighted-conditional' as const,
			wavelengthNm: 550,
			nodeKey: 'n-550',
			lane: 0,
			splitAncestry: [],
			conditionalIntegrand: 12,
		};
		const full = normalizeFullDomainSample(rawSample, 0.25);
		expect(full.ok && full.value.lanes[0]!.extensiveWeight).toBeCloseTo(48, 12);

		const sel = normalizeSelectedStratumSample(rawSample, 's-green', 0.5, 0.2);
		expect(sel.ok && sel.value.lanes[0]!.extensiveWeight).toBeCloseTo(120, 12);

		const bundle = normalizeStratifiedBundle([
			{
				stratumId: 's-blue',
				selectionProbability: 0.5,
				samples: [
					{ ...rawSample, lane: 0, wavelengthNm: 450, conditionalIntegrand: 4 },
					{ ...rawSample, lane: 1, wavelengthNm: 470, conditionalIntegrand: 6 },
				],
			},
			{
				stratumId: 's-red',
				selectionProbability: 0.5,
				samples: [{ ...rawSample, lane: 2, wavelengthNm: 650, conditionalIntegrand: 10 }],
			},
		]);
		// Stratum 1 mean = 5, / p=0.5 => 10 (each sample 4/(2*0.5)=4 and 6/(2*0.5)=6). Stratum 2: 10/(1*0.5)=20. Sum = 30.
		expect(bundle.ok).toBe(true);
		if (bundle.ok) {
			const total = bundle.value.lanes.reduce((acc, l) => acc + l.extensiveWeight, 0);
			expect(total).toBeCloseTo(30, 12);
		}

		const quad = normalizeDiscreteQuadratureNode(rawSample, 'q-hero', 10, 0.5);
		expect(quad.ok && quad.value.lanes[0]!.extensiveWeight).toBeCloseTo(240, 12);

		// Attempting to normalize an already-normalized lane fails closed (never weight twice!).
		const doubleWeight = normalizeFullDomainSample(
			{ ...(quad.ok ? quad.value.lanes[0]! : {}), kind: 'already-normalized' } as unknown as typeof rawSample,
			0.5,
		);
		expect(doubleWeight.ok).toBe(false);

		// Legacy loose flags are rejected.
		const legacyIssues: unknown[] = [];
		validateSinkPayload(
			{
				kind: 'spectral-contribution',
				spectralBasisId: 'cie-v1',
				measureTag: 'radiometric-extensive',
				normalizationLaw: { kind: 'full-domain-sampling', jointPdf: 1 },
				dualApplied: false,
				lanes: [{ wavelengthNm: 550, lane: 0, splitAncestry: [], conditionalIntegrand: 1, extensiveWeight: 1 }],
			},
			'$',
			legacyIssues as never,
		);
		expect((legacyIssues as { code: string }[]).map((i) => i.code)).toContain(
			'forbidden-legacy-normalization-flags',
		);
	});

	it('rejects ordinary (no-S) incident deposits UNCONDITIONALLY, including zero RGB or positive 550nm spectral lanes', () => {
		const spectralSnap = makeSnapshot({ units: fieldUnits(radiometricCoupledUnits()) });
		const domain = makeWorkedExampleDomain(spectralSnap);
		const plan = makeSamplingPlan(spectralSnap);

		const noSSpectral: RootHistoryInput = {
			identityVersion: G4_IDENTITY_VERSION,
			measurementEpoch: 'epoch-1',
			snapshotKey: domain.snapshotKey,
			sourceId: 'src-A',
			replicateId: 'rep-0',
			ordinal: 0,
			sequenceId: 'seq-0',
			designEpoch: 'design-1',
			randomizationId: 'rand-0',
			proposalEpoch: 'prop-epoch-1',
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
					event: 'diffuse',
					measure: 'density',
					mediumStack: [],
					throughput: [1, 1, 1],
					prefixFlags: { hasSpecular: false, hasDiffuse: true, exchangeGap: false },
					status: 'terminal',
					outcome: 'incident',
				},
			],
			sink: [
				{
					eventId: 'ev-illegal-550',
					historyId: 'h1',
					address: makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.25, v: 0.25 } }),
					incomingDirection: [0, 0, 1],
					payload: {
						kind: 'spectral-contribution',
						spectralBasisId: 'cie-1931-v1',
						measureTag: 'radiometric-extensive',
						normalizationLaw: { kind: 'full-domain-sampling', jointPdf: 1 },
						lanes: [{ wavelengthNm: 550, lane: 0, splitAncestry: [0], conditionalIntegrand: 12, extensiveWeight: 12 }],
					},
				},
			],
		};
		const res = admitClosedRootHistory(noSSpectral, plan, domain);
		expect(res.ok).toBe(false);
		if (!res.ok) expect(res.issues.map((i) => i.code)).toContain('incident-without-specular-prefix');

		// Also reject wrong incoming hemisphere and missing child split branch.
		const rgbSnap = makeSnapshot();
		const rgbDomain = makeWorkedExampleDomain(rgbSnap);
		const rgbPlan = makeSamplingPlan(rgbSnap);
		const validRoot = makeClosedRoot({
			plan: rgbPlan,
			ordinal: 0,
			events: [{ eventId: 'ev-a', u: 0.25, v: 0.25, power: 100 }],
		});
		const wrongSide = {
			...validRoot,
			sink: [{ ...validRoot.sink[0]!, incomingDirection: [0, 0, -1] as const }],
		};
		const sideRes = admitClosedRootHistory(wrongSide, rgbPlan, rgbDomain);
		expect(sideRes.ok).toBe(false);
		if (!sideRes.ok) expect(sideRes.issues.map((i) => i.code)).toContain('wrong-hemisphere-side');

		const droppedChild = {
			...validRoot,
			descendants: validRoot.descendants.map((d) =>
				d.historyId === 'h-s1' ? { ...d, expectedChildCount: 2 } : d,
			),
		};
		const childRes = admitClosedRootHistory(droppedChild, rgbPlan, rgbDomain);
		expect(childRes.ok).toBe(false);
		if (!childRes.ok)
			expect(childRes.issues.map((i) => i.code)).toContain('expected-child-count-mismatch');
	});

	it('reuses the admission and lookup of a frozen object only for the same plan and domain', () => {
		const snapshot = makeSnapshot();
		const domain = makeWorkedExampleDomain(snapshot);
		const plan = makeSamplingPlan(snapshot);
		const root = freezeContract(
			makeClosedRoot({ plan, ordinal: 0, events: [{ eventId: 'ev-a', u: 0.25, v: 0.25, power: 100 }] }),
		);
		const first = admitClosedRootHistory(root, plan, domain);
		if (!first.ok) throw new Error(JSON.stringify(first.issues));
		const again = admitClosedRootHistory(root, plan, domain);
		expect(again.ok && again.value).toBe(first.value);
		const fresh = admitClosedRootHistory(structuredClone(root), plan, domain);
		expect(fresh.ok && fresh.value).toEqual(first.value);
		const otherPlan = makeSamplingPlan(snapshot, { proposalEpoch: 'another-proposal' });
		expect(admitClosedRootHistory(root, otherPlan, domain).ok).toBe(false);

		// A caller-owned address can change between lookups, so only frozen ones are kept.
		const open = makeSurfaceAddress({ chart: { kind: 's1-chart', chartId: 'chart-0', u: 0.25, v: 0.25 } });
		const before = domain.resolvePoint(open);
		const chart = open.chart as unknown as { u: number; v: number };
		chart.u = 99;
		expect(before.ok).toBe(true);
		expect(domain.resolvePoint(open).ok).toBe(false);
		const frozen = freezeContract(root.sink[0]!.address);
		expect(domain.resolvePoint(frozen)).toBe(domain.resolvePoint(frozen));
	});

	it('separates sensor ledger (100 + 50 = 150 W) from exclusive ledger (40+10 diffuse + 10+40 absorbed = 100 W)', () => {
		const snap = makeSnapshot();
		const domain = makeWorkedExampleDomain(snap);
		const plan = makeSamplingPlan(snap);
		const twoArrivalRoot = makeClosedRoot({
			plan,
			ordinal: 0,
			events: [
				{ eventId: 'ev-100', u: 0.25, v: 0.25, power: 100 },
				{ eventId: 'ev-50', u: 1.25, v: 0.25, power: 50 },
			],
		});
		const closed = admitClosedRootHistory(twoArrivalRoot, plan, domain);
		expect(closed.ok).toBe(true);
		if (closed.ok) {
			expect(computeSensorLedgerPower(closed.value)).toEqual({ ok: true, value: 150 });
		}
		const exclusive = evaluateExclusiveLedger({
			launchPower: 100,
			diffuseTerminatedPower: 50,
			absorbedPower: 50,
			escapedPower: 0,
			interceptedPower: 0,
			omittedMassBound: 0,
			rouletteResidual: 0,
		});
		expect(exclusive.ok).toBe(true);
		if (exclusive.ok) {
			expect(exclusive.value.accountedTerminalPower).toBe(100);
			expect(exclusive.value.balanceDifference).toBe(0);
		}
	});
});
