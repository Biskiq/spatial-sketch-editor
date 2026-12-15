import { describe, expect, it } from 'vitest';
import {
	validateSurfaceMeasure,
	type SurfaceMeasure,
} from '../../../../src/lib/render/g4/address';
import { worldTermMask } from '../../../../src/lib/render/g4/coverage';
import { walkStoredPathWord } from '../../../../src/lib/render/g4/eye-walk';
import {
	admitFieldQuery,
	fieldQueryDirectory,
} from '../../../../src/lib/render/g4/field-query';
import {
	admitOperatorSolution,
	createOperatorLease,
	operatorSolutionKey,
	type OperatorLease,
	type OperatorSolutionReference,
} from '../../../../src/lib/render/g4/operator';
import {
	advanceForwardPhoton,
	type ForwardPathState,
} from '../../../../src/lib/render/g4/path';
import { EMPTY_PREFIX_FLAGS } from '../../../../src/lib/render/g4/prefix';
import {
	acceptLifecycleCompletion,
	validateProductMessage,
	type G4ProductResponse,
	type LifecycleRecord,
} from '../../../../src/lib/render/g4/protocol';
import {
	admitCompositionPolicy,
	coverageMaskKey,
	gainVectorKey,
	publicationBindingKey,
	validateCompositionPolicy,
	type CompositionPolicy,
	type PublicationBinding,
} from '../../../../src/lib/render/g4/publication';
import {
	createReconstructedField,
	validateReconstructedField,
	type ReconstructedField,
} from '../../../../src/lib/render/g4/reconstructed';
import {
	replaySeedIdentity,
	validateReplayManifest,
	type ReplayManifest,
} from '../../../../src/lib/render/g4/replay';
import { validateReplayStratumAgreement } from '../../../../src/lib/render/g4/replay-helpers';
import {
	admitRootTransaction,
	createRootTransaction,
	createSourceStratum,
	sinkAdmissibleForCoupledQuery,
	validateRootAgainstSourceStratum,
	validateRootTransaction,
	type RootTransaction,
	type SourceStratum,
} from '../../../../src/lib/render/g4/source';
import {
	U_RECEIVER_CONTRACT_NAME,
	U_RECEIVER_CONTRACT_VERSION,
	evaluateUReceiver,
	type UExactEvent,
	type UReceiverQuery,
	type UReceiverStore,
} from '../../../../src/lib/render/g4/u-receiver';
import {
	basisLayoutFor,
	coupledSpectral,
	exitanceUnits,
	fullCoverage,
	incidentDensityUnits,
	lambertDescriptor,
	radianceUnits,
	radiometricUnits,
	rgbSpectral,
	surfaceAddress,
	surfaceMeasure,
} from './g4-test-fixtures';

function baseMeasure(overrides: Partial<SurfaceMeasure> = {}): SurfaceMeasure {
	return surfaceMeasure({
		exchangeOverlaps: [{ key: 'p1', areaM2: 0.75 }],
		displayOverlaps: [{ key: 'px-1', areaM2: 0.75 }],
		...overrides,
	});
}

function startForwardState(historyId: string): ForwardPathState {
	return {
		historyId,
		hasSpecular: false,
		hasDiffuse: false,
		exchangeGap: false,
		bounce: 0,
		alive: true,
		endReason: null,
		scoredEventIds: [],
	};
}

function baseLease(overrides: Partial<OperatorLease> = {}): OperatorLease {
	return createOperatorLease({
		identityVersion: 1,
		leaseId: 'lease-1',
		signature: {
			patches: ['p1', 'p2'],
			overlapKey: 'ov-1',
			operatorGeneration: 'op-1',
			reciprocalOperatorGeneration: 'rop-1',
			qMask: 2,
			qMaskRoute: 'q-exchange',
			activeSystemKey: 'active-1',
			reflectanceKey: 'refl-1',
			solverOptionsKey: 'solve-1',
		},
		factors: null,
		solutions: [
			{
				rhsId: 'rhs-caustic',
				rhsInput: 'already-reflected',
				reflectanceApplied: false,
				solutionGeneration: 'sol-1',
				residual: 1e-4,
				bound: 0.01,
				q: { kind: 'rgb', value: [0.4, 0.5, 0.6] },
				withheld: null,
				patchValidity: [
					{ patchId: 'p1', state: 'valid' },
					{ patchId: 'p2', state: 'withheld', reason: 'lossless-component' },
				],
			},
			{
				rhsId: 'rhs-withheld',
				rhsInput: 'already-reflected',
				reflectanceApplied: false,
				solutionGeneration: 'sol-3',
				residual: 0.2,
				bound: 0.5,
				q: null,
				withheld: { reason: 'lossless-component' },
				patchValidity: [
					{ patchId: 'p1', state: 'withheld', reason: 'lossless-component' },
					{ patchId: 'p2', state: 'withheld', reason: 'lossless-component' },
				],
			},
		],
		...overrides,
	});
}

describe('G4 Stage 1a takeover · independent counterexample & cross-boundary witnesses', () => {
	it('Finding 1: straight-sheet transmission preserves 0.5 W STQ/STU first arrivals, rejects TQ/QSQ, and keeps SQTQ cut operator-dependent', () => {
		const s0 = startForwardState('h-stq');
		const s1 = advanceForwardPhoton(s0, { kind: 'pure-specular' });
		expect(s1.ok).toBe(true);
		if (!s1.ok) return;
		const s2 = advanceForwardPhoton(s1.value.state, { kind: 'sheet-transmission' });
		expect(s2.ok).toBe(true);
		if (!s2.ok) return;

		// STQ / STU first arrival delivers 0.5 W
		const arrival = advanceForwardPhoton(s2.value.state, {
			kind: 'receiver-arrival',
			eventId: 'ev-stq',
			incidentScore: 0.5,
			measure: 'mass',
		});
		expect(arrival.ok).toBe(true);
		if (!arrival.ok) return;
		expect(arrival.value.deposits).toHaveLength(1);
		expect(arrival.value.deposits[0]?.incidentScore).toBe(0.5);
		expect(arrival.value.state.endReason).toBe('scored-arrival');

		// Mixed receiver arrival: varying outgoing lobe selection must not change the arrived deposit
		for (const selected of ['Q', 'U', 'diffuse', 'S'] as const) {
			const mixed = advanceForwardPhoton(s2.value.state, {
				kind: 'mixed-arrival',
				eventId: `ev-mixed-${selected}`,
				incidentScore: 0.5,
				measure: 'mass',
				selected,
			});
			expect(mixed.ok).toBe(true);
			if (!mixed.ok) continue;
			expect(mixed.value.deposits).toHaveLength(1);
			expect(mixed.value.deposits[0]?.incidentScore).toBe(0.5);
		}

		// TQ (no prior S) is ordinary without deposit
		const tOnly = advanceForwardPhoton(startForwardState('h-tq'), { kind: 'sheet-transmission' });
		expect(tOnly.ok).toBe(true);
		if (tOnly.ok) {
			const tq = advanceForwardPhoton(tOnly.value.state, {
				kind: 'receiver-arrival',
				eventId: 'ev-tq',
				incidentScore: 0.5,
				measure: 'mass',
			});
			expect(tq.ok).toBe(true);
			if (tq.ok) {
				expect(tq.value.deposits).toHaveLength(0);
				expect(tq.value.state.endReason).toBe('ordinary-without-deposit');
			}
		}

		// QSQ (diffuse first) is ordinary without deposit
		const qFirst = advanceForwardPhoton(startForwardState('h-qsq'), { kind: 'diffuse' });
		expect(qFirst.ok).toBe(true);
		if (qFirst.ok) {
			expect(qFirst.value.deposits).toHaveLength(0);
			expect(qFirst.value.state.alive).toBe(false);
		}

		// Reverse eye walk: SQTQ with default unqualified sheet cuts at BOTH Qs (light-side Q scores due to gap),
		// whereas operator-admitted straight-sheet exchange cuts only at the eye-side Q.
		const sqtqUnqualified = walkStoredPathWord('SQTQ');
		expect(sqtqUnqualified.steps.filter((step) => step.vertex === 'Q').map((s) => s.scoreQ)).toEqual([
			true,
			true,
		]);
		const sqtqAdmitted = walkStoredPathWord('SQTQ', { sheetBreaksExchange: false });
		expect(sqtqAdmitted.steps.filter((step) => step.vertex === 'Q').map((s) => s.scoreQ)).toEqual([
			true,
			false,
		]);

		// Root transaction with S -> T -> incident 0.5 W must be valid and admitted
		const stqRoot: RootTransaction = {
			identityVersion: 1,
			sourceId: 's1',
			replicateId: 'r1',
			designEpoch: 'd1',
			randomizationId: 'rand-1',
			ordinal: 0,
			proposalId: 'prop-1',
			snapshotKey: 'snap-1',
			sequenceId: 'seq-1',
			status: 'complete',
			complete: true,
			descendants: [
				{
					historyId: 'h-0',
					parentHistoryId: null,
					lane: 0,
					splitAncestry: [],
					expectedChildCount: 1,
					bounce: 0,
					event: 'launch',
					measure: 'mass',
					mediumStack: [],
					throughput: [1, 1, 1],
					prefixFlags: EMPTY_PREFIX_FLAGS,
					status: 'continuing',
					outcome: null,
				},
				{
					historyId: 'h-1',
					parentHistoryId: 'h-0',
					lane: 0,
					splitAncestry: [0],
					expectedChildCount: 1,
					bounce: 1,
					event: 'specular',
					measure: 'mass',
					mediumStack: [],
					throughput: [1, 1, 1],
					prefixFlags: { hasSpecular: true, hasDiffuse: false, exchangeGap: false },
					status: 'continuing',
					outcome: null,
				},
				{
					historyId: 'h-2',
					parentHistoryId: 'h-1',
					lane: 0,
					splitAncestry: [0, 0],
					expectedChildCount: 0,
					bounce: 2,
					event: 'sheet-transmission',
					measure: 'mass',
					mediumStack: [],
					throughput: [0.5, 0.5, 0.5],
					prefixFlags: { hasSpecular: true, hasDiffuse: false, exchangeGap: true },
					status: 'terminal',
					outcome: 'incident',
				},
			],
			sink: [
				{
					eventId: 'ev-stq',
					kind: 'incident',
					historyId: 'h-2',
					address: surfaceAddress(),
					incomingDirection: [0, 0, 1],
					spectral: { kind: 'rgb' },
					scoreWeight: 0.5,
				},
			],
		};
		expect(validateRootTransaction(stqRoot)).toEqual([]);
		expect(admitRootTransaction(stqRoot).admitted).toBe(true);
	});

	it('Finding 2: coupled-spectral split root preserves wavelength-conditioned nodes, rejects projected RGB, and round-trips through distinct spectral filters', () => {
		const coupledUnits = { ...radiometricUnits, spectral: coupledSpectral };
		const stratum = createSourceStratum({
			identityVersion: 1,
			sourceId: 's1',
			snapshotKey: 'snap-1',
			units: coupledUnits,
			baseGain: 1,
			shapeKey: 'rect-1',
			spectrumKey: 'spec-1',
			mediumKey: 'air',
			pdfFamily: 'cosine',
			proposalEpoch: 'pe-1',
			proposalKeys: ['prop-1'],
			sequence: { kind: 'rqmc-prefix', sequenceId: 'seq-1', designEpoch: 'd1' },
			replicates: [{ replicateId: 'r1', randomizationId: 'rand-1' }],
			ranges: [{ replicateId: 'r1', firstOrdinal: 0, count: 4, complete: true }],
			counts: { planned: 4, completed: 4, misses: 0 },
			complete: true,
		});

		// Split root with two wavelength-conditioned incident sinks (coupled nodes + single-lane 550 nm)
		const splitCoupledRoot = createRootTransaction({
			identityVersion: 1,
			sourceId: 's1',
			replicateId: 'r1',
			designEpoch: 'd1',
			randomizationId: 'rand-1',
			ordinal: 0,
			proposalId: 'prop-1',
			snapshotKey: 'snap-1',
			sequenceId: 'seq-1',
			status: 'complete',
			complete: true,
			descendants: [
				{
					historyId: 'h-0',
					parentHistoryId: null,
					lane: 0,
					splitAncestry: [],
					expectedChildCount: 2,
					bounce: 0,
					event: 'launch',
					measure: 'mass',
					mediumStack: [],
					throughput: [1, 1, 1],
					prefixFlags: EMPTY_PREFIX_FLAGS,
					status: 'continuing',
					outcome: null,
				},
				{
					historyId: 'h-lane-a',
					parentHistoryId: 'h-0',
					lane: 0,
					splitAncestry: [0],
					expectedChildCount: 0,
					bounce: 1,
					event: 'specular',
					measure: 'mass',
					mediumStack: [],
					throughput: [1, 1, 1],
					prefixFlags: { hasSpecular: true, hasDiffuse: false, exchangeGap: false },
					status: 'terminal',
					outcome: 'incident',
				},
				{
					historyId: 'h-lane-b',
					parentHistoryId: 'h-0',
					lane: 1,
					splitAncestry: [1],
					expectedChildCount: 0,
					bounce: 1,
					event: 'specular',
					measure: 'mass',
					mediumStack: [],
					throughput: [1, 1, 1],
					prefixFlags: { hasSpecular: true, hasDiffuse: false, exchangeGap: false },
					status: 'terminal',
					outcome: 'incident',
				},
			],
			sink: [
				{
					eventId: 'ev-nodes',
					kind: 'incident',
					historyId: 'h-lane-a',
					address: surfaceAddress(),
					incomingDirection: [0, 0, 1],
					spectral: {
						kind: 'coupled-spectral',
						nodes: [
							{ wavelengthNm: 460, conditionalWeight: 0.2, spectralPdfApplied: true },
							{ wavelengthNm: 550, conditionalWeight: 0.9, spectralPdfApplied: true },
							{ wavelengthNm: 640, conditionalWeight: 0.1, spectralPdfApplied: true },
						],
						normalizationStage: 'per-root-mass',
						dualApplied: false,
						areaNormalized: false,
					},
					scoreWeight: 1.2,
				},
				{
					eventId: 'ev-550',
					kind: 'incident',
					historyId: 'h-lane-b',
					address: surfaceAddress(),
					incomingDirection: [0, 0, 1],
					spectral: {
						kind: 'monochromatic',
						wavelengthNm: 550,
						conditionalWeight: 0.7,
						spectralPdfApplied: true,
						normalizationStage: 'per-root-mass',
					},
					scoreWeight: 0.7,
				},
			],
		});
		expect(validateRootAgainstSourceStratum(splitCoupledRoot, stratum)).toEqual([]);
		expect(splitCoupledRoot.sink.every((s) => sinkAdmissibleForCoupledQuery(s))).toBe(true);

		// Projected RGB diagnostic is rejected against a coupled-spectral stratum
		const projectedRgbRoot = createRootTransaction({
			...splitCoupledRoot,
			descendants: [
				{ ...splitCoupledRoot.descendants[0]!, expectedChildCount: 1 },
				splitCoupledRoot.descendants[1]!,
			],
			sink: [
				{
					eventId: 'ev-rgb',
					kind: 'incident',
					historyId: 'h-lane-a',
					address: surfaceAddress(),
					incomingDirection: [0, 0, 1],
					spectral: { kind: 'rgb', projectedDiagnostic: true },
					scoreWeight: 0.5,
				},
			],
		});
		expect(sinkAdmissibleForCoupledQuery(projectedRgbRoot.sink[0]!)).toBe(false);
		expect(validateRootAgainstSourceStratum(projectedRgbRoot, stratum).map((i) => i.code)).toContain(
			'root-sink-spectral-mismatch',
		);

		// Round-trip from the coupled sink nodes into two differently filtered U responses
		const coupledNodesSink = splitCoupledRoot.sink[0]!;
		expect(coupledNodesSink.spectral.kind).toBe('coupled-spectral');
		if (coupledNodesSink.spectral.kind !== 'coupled-spectral') return;
		const uEvent: UExactEvent = {
			incomingDirection: [0, 0, 1],
			measure: 'mass',
			incident: {
				kind: 'coupled-spectral',
				nodes: coupledNodesSink.spectral.nodes.map((n) => ({
					wavelengthNm: n.wavelengthNm,
					value: n.conditionalWeight,
				})),
			},
			spectralWeight: 1,
			normalizationStage: coupledNodesSink.spectral.normalizationStage,
			sourceId: 's1',
			historyId: coupledNodesSink.historyId,
			eventId: coupledNodesSink.eventId,
			rootKey: 'root-0',
			eventFamily: 'lambert-explicit',
		};
		const coupledRadianceUnits = { ...radianceUnits, source: coupledUnits };
		const store: UReceiverStore = {
			contract: U_RECEIVER_CONTRACT_NAME,
			version: U_RECEIVER_CONTRACT_VERSION,
			leafId: 'leaf-a',
			snapshotKey: 'snap-1',
			fieldGeneration: 'field-1',
			responseGeneration: 'resp-1',
			materialGeneration: 'm1',
			frameGeneration: 'f1',
			address: surfaceAddress(),
			support: {
				leafId: 'leaf-a',
				snapshotKey: 'snap-1',
				fieldGeneration: 'field-1',
				responseGeneration: 'resp-1',
				materialGeneration: 'm1',
				frameGeneration: 'f1',
				region: {
					kind: 's1-chart-polygon',
					chartId: 'wall-chart',
					vertices: [
						{ s: 0, t: 0 },
						{ s: 1, t: 0 },
						{ s: 1, t: 1 },
						{ s: 0, t: 1 },
					],
				},
				coverage: 'supported',
				areaM2: 1,
				supportErrorM2: 0.01,
			},
			spectral: coupledSpectral,
			units: coupledRadianceUnits,
			families: ['lambert-explicit'],
			availableMoments: ['spectral-incident-basis', 'dispersive-wavelength-samples'],
			jointSheenQualified: false,
			coverage: fullCoverage(),
			replayManifestKey: 'replay-1',
			activeSourceIds: ['s1'],
			events: [uEvent],
		};
		const query: UReceiverQuery = {
			contract: U_RECEIVER_CONTRACT_NAME,
			version: U_RECEIVER_CONTRACT_VERSION,
			address: surfaceAddress(),
			leafId: 'leaf-a',
			snapshotKey: 'snap-1',
			fieldGeneration: 'field-1',
			responseGeneration: 'resp-1',
			materialGeneration: 'm1',
			frameGeneration: 'f1',
			outgoingDirection: [0, 0, 1],
			family: 'lambert-explicit',
			spectral: coupledSpectral,
			units: coupledRadianceUnits,
			requiredMoments: ['spectral-incident-basis', 'dispersive-wavelength-samples'],
			sourceFilter: ['s1'],
		};
		const filter550 = evaluateUReceiver(store, query, (_src, events) => {
			const nodes = events[0]!.incident.kind === 'coupled-spectral' ? events[0]!.incident.nodes : [];
			return {
				kind: 'coupled-spectral',
				nodes: nodes.map((n) => ({ wavelengthNm: n.wavelengthNm, value: n.wavelengthNm === 550 ? n.value : 0 })),
			};
		});
		const filter460 = evaluateUReceiver(store, query, (_src, events) => {
			const nodes = events[0]!.incident.kind === 'coupled-spectral' ? events[0]!.incident.nodes : [];
			return {
				kind: 'coupled-spectral',
				nodes: nodes.map((n) => ({ wavelengthNm: n.wavelengthNm, value: n.wavelengthNm === 460 ? n.value : 0 })),
			};
		});
		if (filter550.status === 'withheld') expect(filter550.issues).toEqual([]);
		expect(filter550.status).toBe('radiance');
		expect(filter460.status).toBe('radiance');
		if (filter550.status === 'radiance' && filter460.status === 'radiance') {
			const out550 = filter550.contributions[0]!.output;
			const out460 = filter460.contributions[0]!.output;
			expect(out550.kind).toBe('coupled-spectral');
			expect(out460.kind).toBe('coupled-spectral');
			if (out550.kind === 'coupled-spectral' && out460.kind === 'coupled-spectral') {
				expect(out550.nodes.find((n) => n.wavelengthNm === 550)?.value).toBeCloseTo(0.9);
				expect(out460.nodes.find((n) => n.wavelengthNm === 460)?.value).toBeCloseTo(0.2);
			}
		}
	});

	it('Finding 3: replay manifest and source stratum consume one multi-sequence draw plan across both intervals', () => {
		const ranges = [
			{ sourceId: 's1', replicateId: 'r1', sequenceId: 'seq-1', firstOrdinal: 0, count: 5, complete: true as const },
			{ sourceId: 's1', replicateId: 'r1', sequenceId: 'seq-2', firstOrdinal: 5, count: 5, complete: true as const },
		];
		const manifest: ReplayManifest = {
			manifestVersion: 1,
			recipeVersion: 1,
			identityVersion: 1,
			recipeKey: 'rec-1',
			snapshotKey: 'snap-1',
			sourceIds: ['s1'],
			sourceStrataKeys: ['stratum-s1'],
			proposals: [{ sourceId: 's1', proposalEpoch: 'pe-1', proposalKeys: ['prop-1'] }],
			random: {
				purpose: 'estimation',
				designEpoch: 'd1',
				replicates: [{ replicateId: 'r1', randomizationId: 'rand-1' }],
				rejectionStreams: 'separate-named',
				childStreams: 'separate-named',
			},
			ranges,
			dimensionMapVersion: 1,
			branchMapVersion: 1,
			spectral: rgbSpectral,
			units: incidentDensityUnits,
			geometryDependencies: ['geo-1'],
			materialDependencies: ['mat-1'],
			boundaries: ['bound-1'],
			state: { kind: 'stateless-root-transactions' },
			retention: { class: 'streamed', maxBytes: 1024 },
			optionsKey: 'opt-1',
		};
		expect(validateReplayManifest(manifest)).toEqual([]);

		const stratum: SourceStratum = createSourceStratum({
			identityVersion: 1,
			sourceId: 's1',
			snapshotKey: 'snap-1',
			units: radiometricUnits,
			baseGain: 1,
			shapeKey: 'rect-1',
			spectrumKey: 'spec-1',
			mediumKey: 'air',
			pdfFamily: 'cosine',
			proposalEpoch: 'pe-1',
			proposalKeys: ['prop-1'],
			sequence: { kind: 'rqmc-prefix', sequenceId: 'seq-1', designEpoch: 'd1' },
			replicates: [{ replicateId: 'r1', randomizationId: 'rand-1' }],
			ranges: [
				{ replicateId: 'r1', sequenceId: 'seq-1', firstOrdinal: 0, count: 5, complete: true },
				{ replicateId: 'r1', sequenceId: 'seq-2', firstOrdinal: 5, count: 5, complete: true },
			],
			counts: { planned: 10, completed: 10, misses: 0 },
			complete: true,
		});
		expect(validateReplayStratumAgreement(manifest, stratum)).toEqual([]);

		// Both endpoints (ordinal 2 in seq-1 and ordinal 6 in seq-2) resolve identically and validate
		for (const [ordinal, expectedSeq] of [
			[2, 'seq-1'],
			[6, 'seq-2'],
		] as const) {
			const replayed = replaySeedIdentity(manifest, 'source-sample', 's1', 'r1', {
				kind: 'root',
				ordinal,
			});
			expect(replayed.ok).toBe(true);
			if (!replayed.ok) continue;
			expect(replayed.value.sequenceId).toBe(expectedSeq);

			const root = createRootTransaction({
				identityVersion: 1,
				sourceId: 's1',
				replicateId: 'r1',
				designEpoch: 'd1',
				randomizationId: 'rand-1',
				ordinal,
				proposalId: 'prop-1',
				snapshotKey: 'snap-1',
				sequenceId: replayed.value.sequenceId,
				status: 'complete',
				complete: true,
				descendants: [
					{
						historyId: 'h-0',
						parentHistoryId: null,
						lane: 0,
						splitAncestry: [],
						expectedChildCount: 0,
						bounce: 0,
						event: 'launch',
						measure: 'mass',
						mediumStack: [],
						throughput: [1, 1, 1],
						prefixFlags: EMPTY_PREFIX_FLAGS,
						status: 'terminal',
						outcome: 'miss',
					},
				],
				sink: [
					{
						eventId: `ev-miss-${ordinal}`,
						kind: 'miss',
						historyId: 'h-0',
						spectral: { kind: 'rgb' },
						scoreWeight: 0,
					},
				],
			});
			expect(validateRootAgainstSourceStratum(root, stratum)).toEqual([]);

			// Wrong sequence for that interval is rejected
			const wrongSeq = createRootTransaction({
				...root,
				sequenceId: expectedSeq === 'seq-1' ? 'seq-2' : 'seq-1',
			});
			expect(validateRootAgainstSourceStratum(wrongSeq, stratum).map((i) => i.code)).toContain(
				'root-sequence-mismatch',
			);
		}

		// Disagreement between manifest and stratum is detected explicitly
		const mismatchedStratum = createSourceStratum({
			...stratum,
			ranges: [
				{ replicateId: 'r1', sequenceId: 'seq-1', firstOrdinal: 0, count: 5, complete: true },
				{ replicateId: 'r1', sequenceId: 'seq-1', firstOrdinal: 5, count: 5, complete: true },
			],
		});
		expect(
			validateReplayStratumAgreement(manifest, mismatchedStratum).map((i) => i.code),
		).toContain('draw-plan-range-sequence-mismatch');
	});

	it('Finding 4: rejects missing replicate evidence, distinguishes null vs "null" replicates, and preserves field source set in U evaluation', () => {
		const moments: ReconstructedField['moments'] = ['incident-rgb', 'incident-power'];
		const missingR2Field = createReconstructedField({
			recipeVersion: 1,
			identityVersion: 1,
			snapshotKey: 'snap-1',
			fieldGeneration: 'field-1',
			partitionGeneration: 'part-1',
			basisGeneration: 'basis-1',
			spectral: rgbSpectral,
			units: incidentDensityUnits,
			moments,
			basisLayout: basisLayoutFor(moments),
			binding: {
				materialGeneration: 'm1',
				responseGeneration: 'resp-1',
				frameGeneration: 'f1',
				side: 'front',
			},
			sources: ['s1'],
			sourceMoments: [
				{ sourceId: 's1', replicateId: 'r1', moment: 'incident-rgb', values: [] },
				{ sourceId: 's1', replicateId: 'r1', moment: 'incident-power', values: [] },
			],
			sampling: [
				{ sourceId: 's1', replicateId: 'r1', roots: 5, misses: 5, state: 'sampled' },
				{ sourceId: 's1', replicateId: 'r2', roots: 5, misses: 0, state: 'sampled' },
			],
			validDomain: {
				leafIds: ['leaf-a'],
				areas: [{ leafId: 'leaf-a', areaM2: 0.75, supportErrorM2: 0.01, coverage: 'supported' }],
			},
			reconstruction: {
				settingsKey: 'recon-1',
				operatorKey: 'lease-1',
				solutionGeneration: 'sol-1',
				solution: null,
				bandwidthKey: 'bw-1',
				errorFlags: [],
			},
			error: { relativeBound: 0.05, labels: ['statistical'] },
			coverage: fullCoverage(),
			replayManifestKey: 'replay-1',
			replayOnly: false,
		});
		expect(
			admitFieldQuery(missingR2Field, {
				kind: 'incident',
				measure: baseMeasure(),
				spectral: rgbSpectral,
				representation: 'power',
				sourceFilter: ['s1'],
			}),
		).toMatchObject({ status: 'rejected', code: 'missing-functional' });

		// Typed tuple keys: sampling replicateId "null" string must NOT satisfy aggregate replicateId null!
		const stringNullCollision: ReconstructedField = {
			...missingR2Field,
			sampling: [{ sourceId: 's1', replicateId: 'null', roots: 5, misses: 0, state: 'sampled' }],
			sourceMoments: [
				{ sourceId: 's1', replicateId: null, moment: 'incident-rgb', values: [{ leafId: 'leaf-a', value: [1, 1, 1] }] },
				{ sourceId: 's1', replicateId: null, moment: 'incident-power', values: [{ leafId: 'leaf-a', value: 1 }] },
			],
		};
		expect(validateReconstructedField(stringNullCollision).map((i) => i.code)).toContain(
			'missing-sampling-evidence',
		);

		// Lost source: field query with sourceFilter: null selects ['s1', 's2']; U store with only ['s1'] must withhold!
		const twoSourceUField = createReconstructedField({
			...missingR2Field,
			units: radianceUnits,
			sources: ['s1', 's2'],
			sampling: [
				{ sourceId: 's1', replicateId: null, roots: 5, misses: 0, state: 'sampled' },
				{ sourceId: 's2', replicateId: null, roots: 5, misses: 0, state: 'sampled' },
			],
			sourceMoments: [
				{ sourceId: 's1', replicateId: null, moment: 'incident-rgb', values: [{ leafId: 'leaf-a', value: [1, 1, 1] }] },
				{ sourceId: 's1', replicateId: null, moment: 'incident-power', values: [{ leafId: 'leaf-a', value: 1 }] },
				{ sourceId: 's2', replicateId: null, moment: 'incident-rgb', values: [{ leafId: 'leaf-a', value: [1, 1, 1] }] },
				{ sourceId: 's2', replicateId: null, moment: 'incident-power', values: [{ leafId: 'leaf-a', value: 1 }] },
			],
		});
		const uQueryAll: UReceiverQuery = {
			contract: U_RECEIVER_CONTRACT_NAME,
			version: U_RECEIVER_CONTRACT_VERSION,
			address: surfaceAddress(),
			leafId: 'leaf-a',
			snapshotKey: 'snap-1',
			fieldGeneration: 'field-1',
			responseGeneration: 'resp-1',
			materialGeneration: 'm1',
			frameGeneration: 'f1',
			outgoingDirection: [0, 0, 1],
			family: 'lambert-explicit',
			spectral: rgbSpectral,
			units: radianceUnits,
			requiredMoments: ['incident-rgb'],
			sourceFilter: null,
		};
		const fieldDecision = admitFieldQuery(twoSourceUField, {
			kind: 'u-radiance',
			measure: baseMeasure(),
			query: uQueryAll,
		});
		expect(fieldDecision.status).toBe('admitted');
		if (fieldDecision.status !== 'admitted') return;
		expect(fieldDecision.selectedSources).toEqual(['s1', 's2']);

		const singleSourceStore: UReceiverStore = {
			contract: U_RECEIVER_CONTRACT_NAME,
			version: U_RECEIVER_CONTRACT_VERSION,
			leafId: 'leaf-a',
			snapshotKey: 'snap-1',
			fieldGeneration: 'field-1',
			responseGeneration: 'resp-1',
			materialGeneration: 'm1',
			frameGeneration: 'f1',
			address: surfaceAddress(),
			support: {
				leafId: 'leaf-a',
				snapshotKey: 'snap-1',
				fieldGeneration: 'field-1',
				responseGeneration: 'resp-1',
				materialGeneration: 'm1',
				frameGeneration: 'f1',
				region: {
					kind: 's1-chart-polygon',
					chartId: 'wall-chart',
					vertices: [
						{ s: 0, t: 0 },
						{ s: 1, t: 0 },
						{ s: 1, t: 1 },
						{ s: 0, t: 1 },
					],
				},
				coverage: 'supported',
				areaM2: 1,
				supportErrorM2: 0.01,
			},
			spectral: rgbSpectral,
			units: radianceUnits,
			families: ['lambert-explicit'],
			availableMoments: ['incident-rgb'],
			jointSheenQualified: false,
			coverage: fullCoverage(),
			replayManifestKey: 'replay-1',
			activeSourceIds: ['s1'],
			events: [
				{
					incomingDirection: [0, 0, 1],
					measure: 'mass',
					incident: { kind: 'linear-rgb', value: [0.5, 0.5, 0.5] },
					spectralWeight: 1,
					normalizationStage: 'per-root-mass',
					sourceId: 's1',
					historyId: 'h-1',
					eventId: 'ev-1',
					rootKey: 'r-1',
					eventFamily: 'lambert-explicit',
				},
			],
		};
		// Passing the field-resolved required sources prevents silently dropping s2!
		const uResult = evaluateUReceiver(
			singleSourceStore,
			uQueryAll,
			() => ({ kind: 'rgb', value: [0.5, 0.5, 0.5] }),
			fieldDecision.selectedSources,
		);
		expect(uResult).toMatchObject({
			status: 'explicit-fallback',
			reason: 'evidence-unavailable',
		});
	});

	it('Finding 5: immutable private cache resists caller mutation and rejected preflight performs zero payload reads', () => {
		const moments: ReconstructedField['moments'] = ['incident-rgb', 'incident-power'];
		const field = createReconstructedField({
			recipeVersion: 1,
			identityVersion: 1,
			snapshotKey: 'snap-1',
			fieldGeneration: 'field-1',
			partitionGeneration: 'part-1',
			basisGeneration: 'basis-1',
			spectral: rgbSpectral,
			units: incidentDensityUnits,
			moments,
			basisLayout: basisLayoutFor(moments),
			binding: {
				materialGeneration: 'm1',
				responseGeneration: 'resp-1',
				frameGeneration: 'f1',
				side: 'front',
			},
			sources: ['s1', 's2'],
			sourceMoments: [
				{ sourceId: 's1', replicateId: null, moment: 'incident-rgb', values: [{ leafId: 'leaf-a', value: [1, 1, 1] }] },
				{ sourceId: 's1', replicateId: null, moment: 'incident-power', values: [{ leafId: 'leaf-a', value: 1 }] },
				{ sourceId: 's2', replicateId: null, moment: 'incident-rgb', values: [{ leafId: 'leaf-a', value: [1, 1, 1] }] },
				{ sourceId: 's2', replicateId: null, moment: 'incident-power', values: [{ leafId: 'leaf-a', value: 1 }] },
			],
			sampling: [
				{ sourceId: 's1', replicateId: null, roots: 5, misses: 0, state: 'sampled' },
				{ sourceId: 's2', replicateId: null, roots: 5, misses: 0, state: 'sampled' },
			],
			validDomain: {
				leafIds: ['leaf-a'],
				areas: [{ leafId: 'leaf-a', areaM2: 0.75, supportErrorM2: 0.01, coverage: 'supported' }],
			},
			reconstruction: {
				settingsKey: 'recon-1',
				operatorKey: 'lease-1',
				solutionGeneration: 'sol-1',
				solution: null,
				bandwidthKey: 'bw-1',
				errorFlags: [],
			},
			error: { relativeBound: 0.05, labels: ['statistical'] },
			coverage: fullCoverage(),
			replayManifestKey: 'replay-1',
			replayOnly: false,
		});
		const query = {
			kind: 'incident' as const,
			measure: baseMeasure(),
			spectral: rgbSpectral,
			representation: 'power' as const,
			sourceFilter: null,
		};
		const first = admitFieldQuery(field, query);
		expect(first.status).toBe('admitted');
		if (first.status !== 'admitted') return;
		expect(Object.isFrozen(first.selectedSources)).toBe(true);
		expect(() => {
			(first.selectedSources as string[]).length = 0;
		}).toThrow();

		// Mutating an exported directory snapshot cannot corrupt the private cache
		const dirResult = fieldQueryDirectory(field);
		expect(dirResult.ok).toBe(true);
		if (dirResult.ok) {
			(dirResult.directory.areas as Map<string, unknown>).clear();
			(dirResult.directory.sampling as Map<string, unknown>).clear();
		}
		const second = admitFieldQuery(field, query);
		expect(second).toMatchObject({
			status: 'admitted',
			quality: 'physical-measurement',
			selectedSources: ['s1', 's2'],
		});

		// Provisional unowned field with throwing value getter: rejected absent-source preflight must not touch value
		let valueReads = 0;
		const throwingEntry = {
			leafId: 'leaf-a',
			get value() {
				valueReads += 1;
				throw new Error('preflight read payload value');
			},
		};
		const provisionalField: ReconstructedField = {
			...field,
			sourceMoments: [
				{
					sourceId: 's1',
					replicateId: null,
					moment: 'incident-power',
					values: [throwingEntry as unknown as { leafId: string; value: number }],
				},
			],
		};
		const absentDecision = admitFieldQuery(provisionalField, {
			kind: 'incident',
			measure: baseMeasure(),
			spectral: rgbSpectral,
			representation: 'power',
			sourceFilter: ['s-absent'],
		});
		expect(absentDecision.status).toBe('rejected');
		expect(valueReads).toBe(0);
	});

	it('Finding 6: binds propagated Q to measured patches, active Q route, valid surface, and publication authority/identity', () => {
		const lease = baseLease();
		const p1Ref: OperatorSolutionReference = {
			leaseId: 'lease-1',
			rhsId: 'rhs-caustic',
			solutionGeneration: 'sol-1',
			patchId: 'p1',
		};
		const moments: ReconstructedField['moments'] = ['incident-rgb', 'incident-power'];
		const field = createReconstructedField({
			recipeVersion: 1,
			identityVersion: 1,
			snapshotKey: 'snap-1',
			fieldGeneration: 'field-1',
			partitionGeneration: 'part-1',
			basisGeneration: 'basis-1',
			spectral: rgbSpectral,
			units: exitanceUnits,
			moments,
			basisLayout: basisLayoutFor(moments),
			binding: {
				materialGeneration: 'm1',
				responseGeneration: 'resp-1',
				frameGeneration: 'f1',
				side: 'front',
			},
			sources: ['s1'],
			sourceMoments: [
				{ sourceId: 's1', replicateId: null, moment: 'incident-rgb', values: [{ leafId: 'leaf-a', value: [1, 1, 1] }] },
				{ sourceId: 's1', replicateId: null, moment: 'incident-power', values: [{ leafId: 'leaf-a', value: 1 }] },
			],
			sampling: [{ sourceId: 's1', replicateId: null, roots: 5, misses: 0, state: 'sampled' }],
			validDomain: {
				leafIds: ['leaf-a'],
				areas: [{ leafId: 'leaf-a', areaM2: 0.75, supportErrorM2: 0.01, coverage: 'supported' }],
			},
			reconstruction: {
				settingsKey: 'recon-1',
				operatorKey: 'lease-1',
				solutionGeneration: 'sol-1',
				solution: { lease, reference: p1Ref },
				bandwidthKey: 'bw-1',
				errorFlags: [],
			},
			error: { relativeBound: 0.05, labels: ['statistical'] },
			coverage: fullCoverage(),
			replayManifestKey: 'replay-1',
			replayOnly: false,
		});
		const descriptor = lambertDescriptor();

		// Footprint on p2 (withheld) while reference names p1 -> rejected
		expect(
			admitFieldQuery(field, {
				kind: 'propagated-q',
				measure: baseMeasure({ exchangeOverlaps: [{ key: 'p2', areaM2: 0.75 }] }),
				descriptor,
				solution: p1Ref,
			}).status,
		).toBe('rejected');

		// Footprint straddling p1 (valid) and p2 (withheld) -> rejected
		expect(
			admitFieldQuery(field, {
				kind: 'propagated-q',
				measure: baseMeasure({
					exchangeOverlaps: [
						{ key: 'p1', areaM2: 0.5 },
						{ key: 'p2', areaM2: 0.25 },
					],
				}),
				descriptor,
				solution: p1Ref,
			}),
		).toMatchObject({ status: 'rejected', code: 'solution-withheld' });

		// Empty Q mask / explicit-no-q route -> withheld by operator admission
		const noQLease = baseLease({
			signature: {
				...lease.signature,
				qMask: 0,
				qMaskRoute: 'explicit-no-q',
			},
		});
		expect(admitOperatorSolution(noQLease, p1Ref)).toMatchObject({
			status: 'withheld',
			reason: 'inactive-q-route',
		});

		// Invalid surface measure (coveredAreaM2: 0, missing-coverage, eligible leaf) -> rejected
		const invalidMeasure: SurfaceMeasure = {
			...baseMeasure(),
			coveredAreaM2: 0,
			coverage: 'missing-coverage',
		};
		expect(validateSurfaceMeasure(invalidMeasure).length).toBeGreaterThan(0);
		expect(
			admitFieldQuery(createReconstructedField({ ...field, units: incidentDensityUnits }), {
				kind: 'incident',
				measure: invalidMeasure,
				spectral: rgbSpectral,
				representation: 'power',
				sourceFilter: ['s1'],
			}),
		).toMatchObject({ status: 'rejected', code: 'invalid-query' });

		// Publication physical admission consults OperatorLease and rejects withheld solution
		const withheldRef: OperatorSolutionReference = {
			leaseId: 'lease-1',
			rhsId: 'rhs-withheld',
			solutionGeneration: 'sol-3',
			patchId: 'p1',
		};
		const propMask = worldTermMask(['ordinary-direct', 'g4-local-q', 'g4-propagated-q']);
		const gains = { s1: 1 };
		const cov = fullCoverage();
		const withheldPolicy: CompositionPolicy = {
			identityVersion: 1,
			policyVersion: 1,
			purpose: 'stage',
			suffixOwner: 'explicit-estimator',
			compositionMode: 'complete-replacement',
			worldTermMask: propMask,
			pathCoverage: cov,
			gains,
			quality: 'physical',
			operatorLeaseKey: 'lease-1',
			solution: withheldRef,
			requestToken: 'req-1',
			spectralConversionKey: 'spec-rgb',
			binding: {
				product: 'world',
				snapshotKey: 'snap-1',
				fieldGeneration: 'field-1',
				responseGeneration: 'resp-1',
				applicableSolutionKey: operatorSolutionKey(withheldRef),
				solution: withheldRef,
				compositionMode: 'complete-replacement',
				worldTermMask: propMask,
				suffixOwner: 'explicit-estimator',
				spectralConversionKey: 'spec-rgb',
				gains,
				gainKey: gainVectorKey(gains),
				quality: 'physical',
				coverageKey: coverageMaskKey(cov),
				passId: 'pass-1',
				purpose: 'stage',
				operatorLeaseKey: 'lease-1',
				requestToken: 'req-1',
			},
		};
		// Syntactic parsing passes, but physical admission rejects both missing lease and withheld solution
		expect(validateCompositionPolicy(withheldPolicy)).toEqual([]);
		expect(admitCompositionPolicy(withheldPolicy)).toMatchObject({
			status: 'withheld',
			reason: 'missing-solution-authority',
		});
		expect(admitCompositionPolicy(withheldPolicy, { operatorLease: lease })).toMatchObject({
			status: 'withheld',
			reason: 'solution-withheld',
		});

		// publicationBindingKey distinguishes worldTermMask, suffixOwner, and spectralConversionKey
		const baseBinding: PublicationBinding = {
			product: 'world',
			snapshotKey: 'snap-1',
			fieldGeneration: 'field-1',
			responseGeneration: 'resp-1',
			applicableSolutionKey: null,
			solution: null,
			compositionMode: 'complete-replacement',
			worldTermMask: worldTermMask(['ordinary-direct', 'g4-local-q', 'g4-local-u']),
			suffixOwner: 'explicit-estimator',
			spectralConversionKey: 'spec-rgb',
			gains,
			gainKey: gainVectorKey(gains),
			quality: 'physical',
			coverageKey: coverageMaskKey(cov),
			passId: 'pass-1',
			purpose: 'stage',
			operatorLeaseKey: 'lease-1',
			requestToken: 'req-1',
		};
		const ordinaryBinding: PublicationBinding = {
			...baseBinding,
			worldTermMask: worldTermMask(['ordinary-direct']),
			suffixOwner: 'ordinary-only',
			spectralConversionKey: 'spec-alt',
		};
		expect(publicationBindingKey(baseBinding)).not.toBe(publicationBindingKey(ordinaryBinding));
	});

	it('Finding 7: atomic worker completions preserve reason and generation, clear earlier generation on failure, and reject late/duplicate delivery', () => {
		const token = {
			requestId: 'req-1',
			sessionEpoch: 1,
			generation: 2,
			leaseId: 'lease-1',
			token: 'tok-1',
		};
		const running: LifecycleRecord = {
			token,
			product: 'field-page',
			status: 'running',
			retryCount: 0,
			productGeneration: null,
			revoked: false,
		};
		const queued: LifecycleRecord = { ...running, status: 'queued' };

		// 1. Running -> partial (gen 3) -> failed (clears gen to null, preserves reason)
		const partialMsg: G4ProductResponse = {
			family: 'response',
			requestId: 'req-1',
			token,
			status: 'partial',
			productGeneration: 3,
			result: 'partial',
			retryCount: 0,
		};
		expect(validateProductMessage(partialMsg)).toEqual([]);
		const partial = acceptLifecycleCompletion(running, partialMsg);
		expect(partial.ok).toBe(true);
		if (!partial.ok) return;
		expect(partial.value.productGeneration).toBe(3);

		const failMsg: G4ProductResponse = {
			family: 'response',
			requestId: 'req-1',
			token,
			status: 'failed',
			productGeneration: null,
			result: 'none',
			retryCount: 0,
			reason: 'worker-oom',
		};
		expect(validateProductMessage(failMsg)).toEqual([]);
		const failed = acceptLifecycleCompletion(partial.value, failMsg);
		expect(failed.ok).toBe(true);
		if (!failed.ok) return;
		expect(failed.value.status).toBe('failed');
		expect(failed.value.reason).toBe('worker-oom');
		expect(failed.value.productGeneration).toBeNull();
		// Duplicate/late delivery after failed is rejected
		expect(acceptLifecycleCompletion(failed.value, failMsg).ok).toBe(false);

		// 2. Queued -> refused (preserves reason, no generation)
		const refuseMsg: G4ProductResponse = {
			family: 'response',
			requestId: 'req-1',
			token,
			status: 'refused',
			productGeneration: null,
			result: 'withheld',
			retryCount: 0,
			reason: 'capacity-refused',
		};
		expect(validateProductMessage(refuseMsg)).toEqual([]);
		const refused = acceptLifecycleCompletion(queued, refuseMsg);
		expect(refused.ok).toBe(true);
		if (!refused.ok) return;
		expect(refused.value.status).toBe('refused');
		expect(refused.value.reason).toBe('capacity-refused');
		expect(refused.value.productGeneration).toBeNull();
		expect(acceptLifecycleCompletion(refused.value, refuseMsg).ok).toBe(false);

		// 3. Running -> complete (preserves productGeneration: 7), then duplicate/late rejected
		const completeMsg: G4ProductResponse = {
			family: 'response',
			requestId: 'req-1',
			token,
			status: 'complete',
			productGeneration: 7,
			result: 'value',
			retryCount: 0,
		};
		expect(validateProductMessage(completeMsg)).toEqual([]);
		const completed = acceptLifecycleCompletion(running, completeMsg);
		expect(completed.ok).toBe(true);
		if (!completed.ok) return;
		expect(completed.value.status).toBe('complete');
		expect(completed.value.productGeneration).toBe(7);
		expect(acceptLifecycleCompletion(completed.value, completeMsg).ok).toBe(false);

		// 4. Failure response carrying a non-null productGeneration is rejected by both validators
		const illegalFailWithGen: G4ProductResponse = {
			family: 'response',
			requestId: 'req-1',
			token,
			status: 'failed',
			productGeneration: 7,
			result: 'none',
			retryCount: 0,
			reason: 'worker-oom',
		};
		expect(validateProductMessage(illegalFailWithGen).map((i) => i.code)).toContain(
			'failure-with-product-generation',
		);
		expect(acceptLifecycleCompletion(running, illegalFailWithGen).ok).toBe(false);
	});
});
