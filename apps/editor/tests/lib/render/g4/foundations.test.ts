import { describe, expect, it } from 'vitest';

import {
	basis,
	cie1931,
	projection,
	upsample,
	XYZ_TO_LINEAR_709,
	LAMBDA_MAX_NM,
	LAMBDA_MIN_NM,
} from '$lib/render/transport/spectrum';
import { G4_CONTRACT_VERSION } from '$lib/render/g4/contract';
import {
	G4_SPECTRAL_MAX_NM,
	G4_SPECTRAL_MIN_NM,
	applyGain,
	expectedUnitSymbol,
	readFieldUnits,
	readSourceUnits,
	resolveGain,
	samePowerBasis,
	validateFieldUnits,
	validateSourceUnits,
	type SourceUnits,
} from '$lib/render/g4/units';
import {
	G4_PLAYBACK_WORLD_TERMS_MASK,
	PURPOSE_WORLD_TERM_MASKS,
	createCoverageMask,
	defaultPurposeWorldMask,
	isolatePlaybackWorldTerms,
	validateCoverageMask,
	validatePurposeWorldMask,
	validateSuffixIsolation,
	worldTermMask,
} from '$lib/render/g4/coverage';
import {
	RESPONSE_SPAN_MATRIX,
	createResponseDescriptor,
	readResponseDescriptor,
	requiredMomentsForQuery,
	responseSpanRow,
	validateResponseDescriptor,
	type ResponseDescriptor,
} from '$lib/render/g4/response';
import {
	acceptedSnapshotKey,
	readAcceptedSnapshot,
	readSurfaceAddress,
	readSurfaceMeasure,
	validateAcceptedSnapshot,
	validateSurfaceAddress,
	validateSurfaceFrame,
	validateSurfaceMeasure,
} from '$lib/render/g4/address';
import {
	resolveHalfOpenScoreTie,
	validateScoreTieIntervals,
	type ScoreTieInterval,
} from '$lib/render/g4/tie';
import {
	U_RECEIVER_MIN_STAGE_3B,
	createUReceiverQuery,
	evaluateUReceiver,
	readUReceiverQuery,
	readUReceiverStore,
	uReceiverSupport,
	validateUReceiverQuery,
	type UExactEvent,
	type UReceiverQuery,
	type UReceiverStore,
	type UReceiverSupport,
} from '$lib/render/g4/u-receiver';
import {
	INITIAL_EYE_WALK_STATE,
	MIXED_RESAMPLE_UNTIL_S_SUPPORTED,
	advanceForwardPhoton,
	initialForwardState,
	mixedSpecularContinuationFactor,
	reverseMixedReceiverEligibility,
	stepEyeWalk,
	walkEyeLetters,
	walkStoredPathWord,
} from '$lib/render/g4/path';
import {
	acceptedSnapshot,
	coupledSpectral,
	fullCoverage,
	lambertDescriptor,
	radianceUnits,
	radiometricUnits,
	rgbSpectral,
	surfaceAddress,
	surfaceMeasure,
} from './g4-test-fixtures';

describe('G4 units and spectral basis', () => {
	it('pins G3 spectral interval and matches the accepted photometric fixture', () => {
		expect(G4_CONTRACT_VERSION).toBe(1);
		expect(G4_SPECTRAL_MIN_NM).toBe(LAMBDA_MIN_NM);
		expect(G4_SPECTRAL_MAX_NM).toBe(LAMBDA_MAX_NM);
		expect([LAMBDA_MIN_NM, LAMBDA_MAX_NM]).toEqual([380, 780]);
		// Fixture `spectral` at 0.5 nm midpoint spacing.
		let integralY = 0;
		const vector = [0, 0, 0];
		for (let lambda = 380.25; lambda < 780; lambda += 0.5) {
			const b = basis(lambda);
			const ybar = cie1931(lambda)[1];
			integralY += ybar * 0.5;
			for (let c = 0; c < 3; c += 1) vector[c]! += b[c]! * ybar * 0.5;
		}
		expect(integralY).toBeCloseTo(106.91973544948893, 8);
		expect(vector[0]! / integralY).toBeCloseTo(0.27944544742363536, 9);
		expect(vector[1]! / integralY).toBeCloseTo(0.6644648401821011, 9);
		expect(vector[2]! / integralY).toBeCloseTo(0.056089712394263906, 9);
		// The pinned projection is the dual of the smooth basis; upsampled RGB round-trips.
		let roundTrip = 0;
		for (let lambda = 380.25; lambda < 780; lambda += 0.5) {
			roundTrip += upsample([0.2, 0.4, 0.7], lambda) * projection(lambda)[1]! * 0.5;
		}
		expect(roundTrip).toBeCloseTo(0.4, 6);
		expect(XYZ_TO_LINEAR_709[1]![1]).toBeCloseTo(1.8760108, 10);
	});

	it('requires explicit physical power conversion and rejects inferred watts', () => {
		expect(validateSourceUnits(radiometricUnits)).toEqual([]);
		expect(validateFieldUnits(radianceUnits)).toEqual([]);
		expect(expectedUnitSymbol('radiance', 'W')).toBe('W/(m2*sr)');
		expect(readSourceUnits(radiometricUnits).ok).toBe(true);
		expect(readFieldUnits(radianceUnits).ok).toBe(true);
		expect(
			validateSourceUnits({
				kind: 'photometric',
				powerUnit: 'lm',
				observer: 'cie-1931-2deg',
				spectrumScale: 1,
				powerConversion: 1,
				spectral: rgbSpectral,
			}).map((e) => e.code),
		).toContain('invalid-efficacy');
		expect(
			validateSourceUnits({
				kind: 'radiometric',
				powerUnit: 'relative',
				spectrumScale: 1,
				powerConversion: 1,
				spectral: rgbSpectral,
			}).map((e) => e.code),
		).toContain('radiometric-unit-mismatch');
		const relative: SourceUnits = {
			kind: 'relative',
			powerUnit: 'relative',
			exponent: 0,
			spectral: coupledSpectral,
		};
		expect(validateSourceUnits(relative)).toEqual([]);
		expect(samePowerBasis(relative, relative)).toBe(true);
		expect(samePowerBasis(radiometricUnits, relative)).toBe(false);
		expect(samePowerBasis(radiometricUnits, radiometricUnits)).toBe(true);
	});

	it('resolves gain-only edits against frozen base gain (fixture normalization)', () => {
		expect(resolveGain(3, 1)).toEqual({ ok: true, value: { state: 'active', factor: 3 } });
		expect(resolveGain(0, 1)).toEqual({ ok: true, value: { state: 'hidden', factor: 0 } });
		expect(resolveGain(2, 0).ok).toBe(false);
		// Fixture: a stored 300 at gain 3 (base 100) becomes 200 at gain 2, never 600.
		expect(applyGain(100, 3, 1)).toEqual({ ok: true, value: 300 });
		expect(applyGain(100, 2, 1)).toEqual({ ok: true, value: 200 });
		expect(applyGain(300, 2, 3)).toEqual({ ok: true, value: 200 });
		expect(applyGain(100, 0, 1)).toEqual({ ok: true, value: 0 });
	});
});

describe('G4 coverage, purpose masks and response span', () => {
	it('declares complete term coverage and isolates G4 terms from protected purposes', () => {
		expect(validateCoverageMask(fullCoverage())).toEqual([]);
		const partial = createCoverageMask();
		expect(validateCoverageMask(partial)).toEqual([]);
		expect(partial.terms['local-q'].status).toBe('unsupported');
		expect(partial.terms['local-q'].reason).toBe('not-reported');
		const broken = createCoverageMask({
			'local-q': { status: 'withheld', pathMask: 0, reason: '' },
		});
		expect(validateCoverageMask(broken).map((e) => e.code)).toContain('missing-status-reason');

		for (const purpose of ['capture', 'shadow', 'measurement', 'editor-marks', 'inspection'] as const) {
			expect(defaultPurposeWorldMask(purpose) & G4_PLAYBACK_WORLD_TERMS_MASK).toBe(0);
			expect(validatePurposeWorldMask(purpose, worldTermMask(['g4-local-q']))).not.toEqual([]);
		}
		expect(
			validatePurposeWorldMask('stage', worldTermMask(['ordinary-direct', 'g4-local-q'])),
		).toEqual([]);
		expect(defaultPurposeWorldMask('capture')).toBe(PURPOSE_WORLD_TERM_MASKS.capture);
		const stageMask = worldTermMask([
			'ordinary-direct',
			'g4-local-q',
			'g4-local-u',
			'g4-reflection-playback',
			'g4-transmission-playback',
		]);
		const explicit = isolatePlaybackWorldTerms(stageMask, 'explicit-estimator');
		expect(explicit & G4_PLAYBACK_WORLD_TERMS_MASK).toBe(0);
		expect(explicit & worldTermMask(['ordinary-direct', 'g4-local-q'])).toBe(
			worldTermMask(['ordinary-direct', 'g4-local-q']),
		);
		const playback = isolatePlaybackWorldTerms(stageMask, 'playback');
		expect(playback & worldTermMask(['g4-local-q', 'g4-local-u'])).toBe(0);
		expect(playback & G4_PLAYBACK_WORLD_TERMS_MASK).toBe(G4_PLAYBACK_WORLD_TERMS_MASK);
		expect(validateSuffixIsolation(explicit, 'explicit-estimator')).toEqual([]);
		expect(validateSuffixIsolation(playback, 'playback')).toEqual([]);
		expect(validateSuffixIsolation(stageMask, 'explicit-estimator').map((e) => e.code)).toContain(
			'playback-not-isolated',
		);
	});

	it('freezes the response-span matrix and rejects marginal sheen/coupled Q surrogates', () => {
		expect(RESPONSE_SPAN_MATRIX).toHaveLength(6);
		expect(requiredMomentsForQuery('incident-power')).toEqual(['incident-power']);
		expect(requiredMomentsForQuery('incident-rgb')).toEqual(['incident-rgb', 'incident-power']);
		expect(requiredMomentsForQuery('spectral-lambert')).toEqual([
			'spectral-incident-basis',
			'spectral-material-response',
			'incident-power',
		]);
		expect(requiredMomentsForQuery('coupled-dielectric-diffuse')).toContain(
			'coupled-dielectric-incident-factor',
		);
		expect(requiredMomentsForQuery('charlie-sheen-layered')).toContain('charlie-joint-events');
		expect(requiredMomentsForQuery('dispersive-eye-suffix')).toEqual([
			'dispersive-wavelength-samples',
		]);
		expect(responseSpanRow('dispersive-eye-suffix').alternativeRequiredMoments).toEqual([
			['replay'],
		]);
		expect(responseSpanRow('spectral-lambert').canChange).not.toContain('same-basis-coefficients');
		expect(responseSpanRow('spectral-lambert').limit).toContain('nine b_j w_k');
		const lambert = lambertDescriptor();
		expect(validateResponseDescriptor(lambert)).toEqual([]);
		expect(readResponseDescriptor(lambert).ok).toBe(true);
		expect(createResponseDescriptor(lambert)).toBe(lambert);
		expect(Object.isFrozen(lambert)).toBe(true);

		const sheenQ = withTerms(lambert, [
			{
				id: 'sheen',
				family: 'charlie-sheen-layered',
				class: 'Q',
				weighting: 'nonnegative-additive',
				separable: false,
				propagation: 'q-exchange',
				incidentEligible: true,
			},
		]);
		expect(validateResponseDescriptor(sheenQ).map((e) => e.code)).toEqual(
			expect.arrayContaining(['sheen-family-class', 'sheen-q-surrogate']),
		);
		const sheenMarginal = withTerms(lambert, [
			{
				id: 'sheen',
				family: 'charlie-sheen-layered',
				class: 'U',
				weighting: 'nonnegative-additive',
				separable: true,
				propagation: 'explicit-caustic',
				incidentEligible: true,
			},
		]);
		expect(validateResponseDescriptor(sheenMarginal).map((e) => e.code)).toContain(
			'sheen-marginal-surrogate',
		);
		const coupledQ = withTerms(lambert, [
			{
				id: 'coupled',
				family: 'coupled-dielectric-diffuse',
				class: 'Q',
				weighting: 'nonnegative-additive',
				separable: true,
				propagation: 'q-exchange',
				incidentEligible: true,
			},
		]);
		expect(validateResponseDescriptor(coupledQ).map((e) => e.code)).toContain('coupled-family-class');
		const negativeCompression = {
			...lambert,
			compression: { allowed: false, maxRelativeError: -0.1 },
		};
		expect(validateResponseDescriptor(negativeCompression).map((e) => e.code)).toContain(
			'invalid-compression-error',
		);
		const validSheen = withTerms(lambert, [
			{
				id: 'sheen',
				family: 'charlie-sheen-layered',
				class: 'U',
				weighting: 'nonnegative-additive',
				separable: false,
				propagation: 'explicit-caustic',
				incidentEligible: true,
			},
		]);
		expect(
			validateResponseDescriptor({
				...validSheen,
				requiredMoments: ['charlie-joint-events'],
				angularBasis: { kind: 'directional-events', frameGeneration: 'f1', eventKey: 'e1' },
			}).map((e) => e.code),
		).toEqual([]);
		expect(
			validateResponseDescriptor({
				...validSheen,
				requiredMoments: ['charlie-joint-events'],
				angularBasis: { kind: 'scalar-lambert' },
			}).map((e) => e.code),
		).toContain('sheen-marginal-basis');
		const validCoupled = withTerms(lambert, [
			{
				id: 'coupled',
				family: 'coupled-dielectric-diffuse',
				class: 'U',
				weighting: 'nonnegative-additive',
				separable: true,
				propagation: 'explicit-caustic',
				incidentEligible: true,
			},
		]);
		expect(
			validateResponseDescriptor({
				...validCoupled,
				requiredMoments: ['coupled-dielectric-incident-factor'],
				angularBasis: { kind: 'directional-events', frameGeneration: 'f1', eventKey: 'e1' },
			}).map((e) => e.code),
		).toEqual([]);
		expect(
			validateResponseDescriptor({
				...validCoupled,
				requiredMoments: ['coupled-dielectric-incident-factor'],
				angularBasis: { kind: 'scalar-lambert' },
			}).map((e) => e.code),
		).toContain('coupled-scalar-basis');
	});
});

describe('G4 addresses, measures, snapshots and half-open tie rule', () => {
	it('validates surface frame parity and snapshot pin/content identity', () => {
		const address = surfaceAddress();
		expect(validateSurfaceAddress(address)).toEqual([]);
		expect(readSurfaceAddress(address).ok).toBe(true);
		expect(
			validateSurfaceFrame(
				{ normal: [0, 0, 1], tangent: [1, 0, 0], bitangent: [0, 1, 0] },
				-1,
			).map((e) => e.code),
		).toContain('frame-parity-mismatch');
		const flipped = { ...address, parity: -1 as const };
		expect(validateSurfaceAddress(flipped).map((e) => e.code)).toContain('frame-parity-mismatch');
		const snapshot = acceptedSnapshot();
		expect(validateAcceptedSnapshot(snapshot)).toEqual([]);
		expect(readAcceptedSnapshot(snapshot).ok).toBe(true);
		const badPin = {
			...snapshot,
			pins: [{ key: 'geometry', expectedDigest: 'a', actualDigest: 'b' }],
		};
		expect(validateAcceptedSnapshot(badPin).map((e) => e.code)).toContain('pin-digest-mismatch');
		const otherRevision = {
			...snapshot,
			acceptedRevision: { ...snapshot.acceptedRevision, revisionId: 'rev-2' },
		};
		expect(acceptedSnapshotKey(otherRevision)).not.toBe(acceptedSnapshotKey(snapshot));
	});

	it('separates missing coverage from sampled zero in surface measures', () => {
		const measure = surfaceMeasure();
		expect(validateSurfaceMeasure(measure)).toEqual([]);
		expect(readSurfaceMeasure(measure).ok).toBe(true);
		const missing = {
			...measure,
			coveredAreaM2: 0,
			supportErrorM2: 0,
			coverage: 'missing-coverage' as const,
			leaf: { kind: 'none' as const, reason: 'uncharted' },
			exchangeOverlaps: [],
			displayOverlaps: [],
		};
		expect(validateSurfaceMeasure(missing)).toEqual([]);
		expect(
			validateSurfaceMeasure({ ...measure, coverage: 'missing-coverage', leaf: missing.leaf }).map(
				(e) => e.code,
			),
		).toContain('missing-coverage-with-area');
		expect(validateSurfaceMeasure({ ...measure, coverage: 'sampled-zero' as const })).toEqual([]);
		expect(
			validateSurfaceMeasure({
				...measure,
				coveredAreaM2: 0,
				coverage: 'supported',
			}).map((e) => e.code),
		).toContain('positive-domain-zero-area');
		expect(
			validateSurfaceMeasure({ ...measure, leaf: { kind: 'none', reason: 'x' } }).map((e) => e.code),
		).toContain('positive-domain-without-leaf');
		expect(
			validateSurfaceMeasure({
				...measure,
				exchangeOverlaps: [{ key: 'o', areaM2: 2 }],
			}).map((e) => e.code),
		).toContain('overlap-exceeds-measure');
	});

	it('assigns boundary scores once with a stable half-open rule', () => {
		const intervals: ScoreTieInterval[] = [
			{ leafId: 'b', domainKey: 'v', start: 0, end: 1 },
			{ leafId: 'a', domainKey: 'v', start: 1, end: 2 },
		];
		expect(validateScoreTieIntervals(intervals)).toEqual([]);
		expect(resolveHalfOpenScoreTie(intervals, 0)).toEqual({ ok: true, value: intervals[0] });
		expect(resolveHalfOpenScoreTie(intervals, 1)).toEqual({ ok: true, value: intervals[1] });
		expect(resolveHalfOpenScoreTie(intervals, 2)).toEqual({ ok: true, value: null });
		expect(resolveHalfOpenScoreTie([...intervals].reverse(), 1)).toEqual({ ok: true, value: intervals[1] });
		const overlapping = [
			{ leafId: 'a', domainKey: 'v', start: 0, end: 1.5 },
			{ leafId: 'b', domainKey: 'v', start: 1, end: 2 },
		];
		expect(validateScoreTieIntervals(overlapping).map((e) => e.code)).toContain('overlapping-tie-interval');
		expect(resolveHalfOpenScoreTie(overlapping, 1).ok).toBe(false);
	});
});

describe('G4 minimum explicit U receiver contract', () => {
	const event = (overrides: Partial<UExactEvent> = {}): UExactEvent => ({
		incomingDirection: [0, 0, 1],
		measure: 'mass',
		incident: { kind: 'linear-rgb', value: [7, 0, 0] },
		spectralWeight: 1,
		normalizationStage: 'per-root-mass',
		sourceId: 's1',
		historyId: 'h1',
		eventId: 'e1',
		rootKey: 'root-1',
		eventFamily: 'lambert-explicit',
		...overrides,
	});
	const support = (overrides: Partial<UReceiverSupport> = {}): UReceiverSupport => ({
		leafId: 'leaf-a',
		snapshotKey: 'snap-1',
		fieldGeneration: 'field-1',
		responseGeneration: 'resp-1',
		materialGeneration: 'm1',
		frameGeneration: 'f1',
		coverage: 'supported',
		areaM2: 0.5,
		supportErrorM2: 0.01,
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
		...overrides,
	});
	const store = (overrides: Partial<UReceiverStore> = {}): UReceiverStore => ({
		contract: 'g4-explicit-u-receiver/v1',
		version: 1,
		address: surfaceAddress(),
		leafId: 'leaf-a',
		snapshotKey: 'snap-1',
		fieldGeneration: 'field-1',
		responseGeneration: 'resp-1',
		materialGeneration: 'm1',
		frameGeneration: 'f1',
		support: support(),
		spectral: rgbSpectral,
		units: radianceUnits,
		families: ['lambert-explicit', 'coupled-dielectric-diffuse', 'charlie-sheen-layered'],
		activeSourceIds: ['s1'],
		events: [event()],
		replayManifestKey: 'replay-1',
		jointSheenQualified: false,
		availableMoments: [
			'incident-rgb',
			'incident-power',
			'coupled-dielectric-incident-factor',
			'charlie-joint-events',
		],
		coverage: fullCoverage(),
		...overrides,
	});
	const query = (overrides: Partial<UReceiverQuery> = {}): UReceiverQuery => ({
		contract: 'g4-explicit-u-receiver/v1',
		version: 1,
		address: surfaceAddress(),
		leafId: 'leaf-a',
		snapshotKey: 'snap-1',
		fieldGeneration: 'field-1',
		responseGeneration: 'resp-1',
		outgoingDirection: [0, 0, 1],
		materialGeneration: 'm1',
		frameGeneration: 'f1',
		spectral: rgbSpectral,
		units: radianceUnits,
		family: 'lambert-explicit',
		sourceFilter: null,
		requiredMoments: ['incident-rgb'],
		...overrides,
	});

	it('evaluates exact events, preserves incident score and tags radiance with coverage/replay', () => {
		expect(U_RECEIVER_MIN_STAGE_3B.contract).toBe('g4-explicit-u-receiver/v1');
		expect(U_RECEIVER_MIN_STAGE_3B.deferredToStage4).toContain('streamed-replay-only-store');
		expect(validateUReceiverQuery(query())).toEqual([]);
		expect(readUReceiverQuery(query()).ok).toBe(true);
		expect(readUReceiverStore(store()).ok).toBe(true);
		expect(createUReceiverQuery(query()).requiredMoments).toEqual(['incident-rgb']);
		let seenScore = -1;
		let seenNormalization = '';
		const result = evaluateUReceiver(store(), query(), (sourceId, events) => {
			expect(sourceId).toBe('s1');
			const incident = events[0]!.incident;
			seenScore = incident.kind === 'linear-rgb' ? incident.value[0]! : -1;
			seenNormalization = events[0]!.normalizationStage;
			expect(events[0]!.eventId).toBe('e1');
			expect(events[0]!.rootKey).toBe('root-1');
			return { kind: 'rgb', value: [0.1, 0.2, 0.3] };
		});
		expect(seenScore).toBe(7); // no extra arrival cosine is applied by the contract
		expect(seenNormalization).toBe('per-root-mass');
		expect(result.status).toBe('radiance');
		if (result.status === 'radiance') {
			expect(result.valueKind).toBe('physical-measurement');
			expect(result.contributions).toEqual([
				{
					sourceId: 's1',
					output: { kind: 'rgb', value: [0.1, 0.2, 0.3] },
					tag: { owner: 'g4-u', family: 'lambert-explicit', sourceId: 's1', valueKind: 'physical-measurement' },
				},
			]);
			expect(result.leafId).toBe('leaf-a');
			expect(result.replayManifestKey).toBe('replay-1');
			expect(result.coverage.terms['local-u'].status).toBe('covered');
			expect(result.addressKey).toContain('world/wall-1');
		}
	});

	it('fails closed for sheen joint kernel, replay-only, hemisphere and missing functionals', () => {
		const sheenQuery = query({
			family: 'charlie-sheen-layered',
			requiredMoments: ['charlie-joint-events'],
		});
		expect(uReceiverSupport(store({ jointSheenQualified: false }), sheenQuery)).toMatchObject({
			status: 'explicit-fallback',
			reason: 'joint-kernel-required',
			missingFunctional: ['charlie-joint-events'],
		});
		const sheenOk = store({
			jointSheenQualified: true,
			events: [event({ eventFamily: 'charlie-sheen-layered' })],
		});
		expect(uReceiverSupport(sheenOk, sheenQuery).status).toBe('evaluate');
		expect(uReceiverSupport(store({ events: null }), query())).toMatchObject({
			status: 'explicit-fallback',
			reason: 'replay-required',
		});
		const below = query({ outgoingDirection: [0, 0, -1] });
		expect(uReceiverSupport(store(), below)).toMatchObject({
			status: 'explicit-fallback',
			reason: 'hemisphere-mismatch',
		});
		const missingMoment = query({ requiredMoments: ['incident-rgb', 'incident-signed-dual'] });
		expect(uReceiverSupport(store(), missingMoment)).toMatchObject({
			status: 'explicit-fallback',
			reason: 'missing-functional',
			missingFunctional: ['incident-signed-dual'],
		});
		expect(
			uReceiverSupport(
				store({
					families: ['coupled-dielectric-diffuse'],
					events: [event({ eventFamily: 'coupled-dielectric-diffuse' })],
				}),
				query(),
			),
		).toMatchObject({
			status: 'explicit-fallback',
			reason: 'family-not-provided',
		});
		expect(
			uReceiverSupport(
				store({ materialGeneration: 'm2', support: support({ materialGeneration: 'm2' }) }),
				query(),
			),
		).toMatchObject({
			status: 'explicit-fallback',
			reason: 'identity-mismatch',
		});
		expect(evaluateUReceiver(store(), query(), () => null)).toMatchObject({
			status: 'explicit-fallback',
			reason: 'kernel-unavailable',
		});
		expect(
			evaluateUReceiver(store(), query(), () => ({ kind: 'rgb', value: [-1, 0, 0] })),
		).toMatchObject({ status: 'withheld', reason: 'invalid-u-output' });
	});

	it('supports coupled dielectric exact events with explicit factor requirement', () => {
		const coupledQuery = query({
			family: 'coupled-dielectric-diffuse',
			requiredMoments: ['incident-rgb', 'coupled-dielectric-incident-factor'],
		});
		expect(validateUReceiverQuery(coupledQuery)).toEqual([]);
		const result = evaluateUReceiver(
			store({ events: [event({ eventFamily: 'coupled-dielectric-diffuse' })] }),
			coupledQuery,
			(_sourceId, events) => ({ kind: 'rgb', value: [events.length, 0, 0] }),
		);
		expect(result.status).toBe('radiance');
		expect(
			validateUReceiverQuery({ ...coupledQuery, requiredMoments: ['incident-rgb'] }).map((e) => e.code),
		).toContain('missing-coupled-moment');
		expect(
			readUReceiverStore({
				...store(),
				events: [event({ incident: { kind: 'linear-rgb', value: [-1, 0, 0] } })],
			}).ok,
		).toBe(false);
		// A front receiver with +Z normals cannot admit an incoming -Z event.
		expect(
			readUReceiverStore({ ...store(), events: [event({ incomingDirection: [0, 0, -1] })] }).ok,
		).toBe(false);
	});
});

describe('G4 forward-caustic and reverse eye-walk rules', () => {
	it('never scores a mixed receiver before S and ends non-S selections without deposit', () => {
		let state = initialForwardState('h');
		const selectedQ = advanceForwardPhoton(state, { kind: 'mixed-arrival', eventId: 'e0', selected: 'Q' });
		expect(selectedQ.ok).toBe(true);
		if (selectedQ.ok) {
			expect(selectedQ.value.deposits).toEqual([]);
			expect(selectedQ.value.state).toMatchObject({ alive: false, endReason: 'ordinary-without-deposit' });
		}
		const selectedDiffuse = advanceForwardPhoton(state, { kind: 'mixed-arrival', eventId: 'e0', selected: 'diffuse' });
		expect(selectedDiffuse.ok && selectedDiffuse.value.deposits).toEqual([]);
		const selectedS = advanceForwardPhoton(state, { kind: 'mixed-arrival', eventId: 'e0', selected: 'S' });
		expect(selectedS.ok).toBe(true);
		if (selectedS.ok) {
			expect(selectedS.value.deposits).toEqual([]);
			expect(selectedS.value.state).toMatchObject({ hasSpecular: true, bounce: 1, alive: true });
			state = selectedS.value.state;
		}
		// After a prior S, a mixed arrival scores once and only a selected S lobe continues.
		const scored = advanceForwardPhoton(state, {
			kind: 'mixed-arrival',
			eventId: 'e1',
			selected: 'S',
			incidentScore: 0.25,
			measure: 'density',
		});
		expect(scored.ok).toBe(true);
		if (scored.ok) {
			expect(scored.value.deposits).toEqual([
				{ historyId: 'h', eventId: 'e1', kind: 'incident-power', incidentScore: 0.25, measure: 'density' },
			]);
			expect(scored.value.state).toMatchObject({
				hasSpecular: true,
				bounce: 2,
				alive: true,
				endReason: null,
				scoredEventIds: ['e1'],
			});
			state = scored.value.state;
		}
		const scoredNonS = advanceForwardPhoton(state, {
			kind: 'mixed-arrival',
			eventId: 'e2',
			selected: 'Q',
			incidentScore: 0.5,
			measure: 'density',
		});
		expect(scoredNonS.ok && scoredNonS.value.state).toMatchObject({
			alive: false,
			endReason: 'scored-arrival',
			scoredEventIds: ['e1', 'e2'],
		});
		const duplicate = advanceForwardPhoton(state, {
			kind: 'mixed-arrival',
			eventId: 'e1',
			selected: 'Q',
			incidentScore: 0.5,
			measure: 'density',
		});
		expect(duplicate.ok).toBe(false);
		if (!duplicate.ok) expect(duplicate.issues.map((e) => e.code)).toContain('duplicate-event-scoring');
		// Pure specular after S continues; receiver arrival scores once.
		const pure = advanceForwardPhoton(state, { kind: 'pure-specular' });
		expect(pure.ok && pure.value.deposits).toEqual([]);
		const receiver = advanceForwardPhoton(state, {
			kind: 'receiver-arrival',
			eventId: 'e3',
			incidentScore: 3,
			measure: 'mass',
		});
		expect(receiver.ok && receiver.value.deposits[0]?.incidentScore).toBe(3);
		// Before S a receiver arrival is ordinary and unscored.
		const before = advanceForwardPhoton(initialForwardState('h'), {
			kind: 'receiver-arrival',
			eventId: 'e0',
			incidentScore: 3,
			measure: 'mass',
		});
		expect(before.ok && before.value.deposits).toEqual([]);
	});

	it('uses the frozen S-continuation proposals and rejects resample-until-S', () => {
		expect(MIXED_RESAMPLE_UNTIL_S_SUPPORTED).toBe(false);
		expect(mixedSpecularContinuationFactor(0.2, 0.5, { kind: 's-only-proposal', qS: 0.5 })).toEqual({
			ok: true,
			value: 0.2,
		});
		expect(mixedSpecularContinuationFactor(0.2, 0.5, { kind: 'full-mixture', q: 0.5 })).toEqual({
			ok: true,
			value: 0.2,
		});
		expect(
			mixedSpecularContinuationFactor(0.2, 0.5, { kind: 'label-after-direction', q: 0.5, pS: 0.4 }),
		).toEqual({ ok: true, value: 0.5 });
		expect(
			mixedSpecularContinuationFactor(0.2, 0.5, { kind: 'resample-until-S' } as never).ok,
		).toBe(false);
		expect(mixedSpecularContinuationFactor(0.2, 0.5, { kind: 'full-mixture', q: 0 }).ok).toBe(false);
		expect(
			mixedSpecularContinuationFactor(0.2, 0.5, {
				kind: 'label-after-direction',
				q: 0.5,
				pS: 0,
			}).ok,
		).toBe(false);
	});

	it('matches the reverse eye-walk state rules for fixture representative words', () => {
		expect(INITIAL_EYE_WALK_STATE).toEqual({ allowQ: true, gap: false });
		expect(stepEyeWalk(INITIAL_EYE_WALK_STATE, 'Q')).toMatchObject({
			scoreQ: true,
			state: { allowQ: false, gap: false },
		});
		expect(stepEyeWalk(INITIAL_EYE_WALK_STATE, 'T')).toMatchObject({
			scoreQ: false,
			state: { allowQ: true, gap: true },
		});
		expect(stepEyeWalk({ allowQ: false, gap: true }, 'Q')).toMatchObject({
			scoreQ: true,
			state: { allowQ: false, gap: false },
		});
		expect(stepEyeWalk(INITIAL_EYE_WALK_STATE, 'S')).toMatchObject({
			state: { allowQ: true, gap: false },
		});
		expect(stepEyeWalk(INITIAL_EYE_WALK_STATE, 'U')).toMatchObject({
			scoreU: true,
			state: { allowQ: true, gap: false },
		});
		expect(stepEyeWalk({ allowQ: false, gap: true }, 'C')).toEqual({
			state: { allowQ: false, gap: true },
			scoreQ: false,
			scoreU: false,
		});
		expect(walkStoredPathWord('SCQ').steps.map((s) => [s.vertex, s.scoreQ])).toEqual([
			['Q', true],
			['C', false],
			['S', false],
		]);
		// Stored words are light-first; walkStoredPathWord reads them from the eye end.
		const sq = walkStoredPathWord('SQ');
		expect(sq.steps.map((s) => [s.vertex, s.scoreQ])).toEqual([
			['Q', true],
			['S', false],
		]);
		const square = walkEyeLetters(['Q', 'Q', 'S']);
		expect(square.steps.map((s) => s.scoreQ)).toEqual([true, false, false]);
		const suspendedQ = walkStoredPathWord('SQTQ');
		expect(suspendedQ.steps.map((s) => [s.vertex, s.scoreQ])).toEqual([
			['Q', true],
			['T', false],
			['Q', true],
			['S', false],
		]);
		const suq = walkStoredPathWord('SUQ');
		expect(suq.steps.map((s) => [s.vertex, s.scoreQ, s.scoreU])).toEqual([
			['Q', true, false],
			['U', false, true],
			['S', false, false],
		]);
		expect(reverseMixedReceiverEligibility([])).toMatchObject({ mixedQScored: true, mixedUScored: true });
		expect(reverseMixedReceiverEligibility(['Q'])).toMatchObject({ mixedQScored: false });
		expect(reverseMixedReceiverEligibility(['T'])).toMatchObject({ mixedQScored: true });
		expect(reverseMixedReceiverEligibility(['Q', 'S'])).toMatchObject({ mixedQScored: true });
	});
});

function withTerms(base: ResponseDescriptor, terms: ResponseDescriptor['terms']): ResponseDescriptor {
	return { ...base, terms };
}
