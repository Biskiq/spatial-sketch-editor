import { describe, expect, it } from 'vitest';
import { G4ContractError, G4_IDENTITY_VERSION, G4_RECIPE_VERSION } from '$lib/render/g4/contract';
import {
	RESPONSE_SPAN_MATRIX,
	createResponseDescriptor,
	lambertSpanForSpectral,
	readResponseDescriptor,
	requiredMomentsForQuery,
	requiredMomentsSatisfied,
	responseSpanRow,
	termHasClass,
	type AngularBasis,
	type DiffuseResponseFamily,
	type ResponseDescriptor,
	type ResponseSpanQuery,
} from '$lib/render/g4/response';
import {
	accumulateSeparableMoments,
	evaluateExactKernelRgb,
	evaluateExactResponse,
	evaluateRgbKernel,
	evaluateSeparableResponse,
	relightRgbLambertMoments,
	relightSpectralLambertMoments,
	resolveDiffuseKernel,
	responseDescriptorKey,
	supportsSeparableMoments,
	type Dir,
	type ResponseIncidentEvent,
} from '$lib/render/g4/response-eval';
import {
	LOW_RANK_MODE_TOLERANCE,
	binCenterDirection,
	computeCompressionMetrics,
	createDirectionalBinRepresentation,
	createLowRankRepresentation,
	directionToBin,
	estimateRepresentationBytes,
	evaluateApproximateKernelRgb,
	evaluateApproximateKernelSpectral,
	evaluateBoundedRepresentation,
	hemisphereSeeds,
	representationKernelCallsPerQuery,
} from '$lib/render/g4/response-compression';

const FRAME = {
	frameGeneration: 'test-frame',
	normalModel: 'matched-shading-geometric' as const,
	parity: 1 as const,
};
const RGB_MODEL = { kind: 'rgb' as const, space: 'linear-rec709' as const, modelVersion: 1 as const };
const SPECTRAL_MODEL = {
	kind: 'coupled-spectral' as const,
	observer: 'cie-1931-2deg' as const,
	basisVersion: 1 as const,
	minNm: 380 as const,
	maxNm: 780 as const,
	quadrature: 'shared-nodes' as const,
	modelVersion: 1 as const,
};
const LAMBERT_SHADING = {
	rho: [0.6, 0.45, 0.3] as const,
	f0: [0, 0, 0] as const,
	roughness: 0.8,
	metalness: 0,
	emission: [0, 0, 0] as const,
	labels: ['test', 'lambert'],
};
const COUPLED_SHADING = {
	rho: [0.55, 0.42, 0.3] as const,
	f0: [0.04, 0.04, 0.04] as const,
	roughness: 0.35,
	metalness: 0,
	clearcoat: 0.5,
	clearcoatRoughness: 0.15,
	anisotropy: 0.3,
	emission: [0, 0, 0] as const,
	labels: ['test', 'coupled'],
};
const CHARLIE_SHADING = {
	rho: [0.35, 0.3, 0.25] as const,
	f0: [0.04, 0.04, 0.04] as const,
	roughness: 0.45,
	metalness: 0,
	sheen: [0.7, 0.5, 0.35] as const,
	sheenRoughness: 0.35,
	emission: [0, 0, 0] as const,
	labels: ['test', 'charlie'],
};
const NO_COMPRESSION = { allowed: false, maxRelativeError: 0 } as const;
const COMPRESSION = { allowed: true, maxRelativeError: 0.1 } as const;

function termsFor(family: DiffuseResponseFamily, cls: 'Q' | 'U') {
	if (family === 'lambert-uncoupled') {
		return [
			{
				id: 'lambert',
				family,
				class: cls,
				weighting: 'nonnegative-additive' as const,
				separable: true,
				propagation: cls === 'Q' ? ('q-exchange' as const) : ('explicit-caustic' as const),
				incidentEligible: true,
			},
		];
	}
	if (family === 'coupled-dielectric-diffuse') {
		return [
			{
				id: 'coupled',
				family,
				class: cls,
				weighting: 'nonnegative-additive' as const,
				separable: true,
				propagation: 'explicit-caustic' as const,
				incidentEligible: true,
			},
		];
	}
	return [
		{
			id: 'sheen',
			family,
			class: cls,
			weighting: 'nonnegative-additive' as const,
			separable: false,
			propagation: 'explicit-caustic' as const,
			incidentEligible: true,
		},
		{
			id: 'base',
			family,
			class: cls,
			weighting: 'nonnegative-additive' as const,
			separable: false,
			propagation: 'explicit-caustic' as const,
			incidentEligible: true,
		},
	];
}

function descriptor(args: {
	id: string;
	family: DiffuseResponseFamily;
	cls?: 'Q' | 'U';
	spectral?: typeof RGB_MODEL | typeof SPECTRAL_MODEL;
	shading: ResponseDescriptor['shading'];
	query?: ResponseSpanQuery;
	requiredMoments?: ResponseDescriptor['requiredMoments'];
	angularBasis?: AngularBasis;
	compression?: ResponseDescriptor['compression'];
}): ResponseDescriptor {
	const cls = args.cls ?? (args.family === 'lambert-uncoupled' ? 'Q' : 'U');
	return createResponseDescriptor({
		recipeVersion: G4_RECIPE_VERSION,
		identityVersion: G4_IDENTITY_VERSION,
		materialGeneration: `test-${args.id}`,
		side: 'front',
		frame: FRAME,
		spectral: args.spectral ?? RGB_MODEL,
		shading: args.shading,
		query:
			args.query ??
			(args.family === 'lambert-uncoupled'
				? 'incident-rgb'
				: args.family === 'coupled-dielectric-diffuse'
					? 'coupled-dielectric-diffuse'
					: 'charlie-sheen-layered'),
		family: args.family,
		class: cls,
		terms: termsFor(args.family, cls),
		incidentEligible: true,
		requiredMoments:
			args.requiredMoments ??
			(args.family === 'lambert-uncoupled'
				? ['incident-rgb', 'incident-power']
				: args.family === 'coupled-dielectric-diffuse'
					? ['coupled-dielectric-incident-factor', 'spectral-material-response', 'incident-power']
					: ['charlie-joint-events', 'spectral-material-response', 'incident-power']),
		angularBasis: args.angularBasis ?? {
			kind: 'directional-events',
			frameGeneration: FRAME.frameGeneration,
			eventKey: `events-${args.id}`,
		},
		compression: args.compression ?? NO_COMPRESSION,
		replayManifestKey: `replay-${args.id}`,
	});
}

function codeOf(fn: () => unknown): string {
	try {
		fn();
	} catch (error) {
		expect(error).toBeInstanceOf(G4ContractError);
		return (error as G4ContractError).issues[0]!.code;
	}
	throw new Error('Expected a G4ContractError.');
}

const dir = (mu: number, phi: number): Dir => {
	const s = Math.sqrt(Math.max(0, 1 - mu * mu));
	return [s * Math.cos(phi), s * Math.sin(phi), mu];
};
const VIEW = dir(0.6, 0.3);
const RGB_EVENTS: readonly ResponseIncidentEvent[] = [
	{ kind: 'rgb', direction: dir(0.9, 0.1), linearRgb: [0.4, 0.5, 0.6], power: 1 },
	{ kind: 'rgb', direction: dir(0.3, 1.4), linearRgb: [0.2, 0.3, 0.5], power: 0.5 },
];
const SPECTRAL_EVENTS: readonly ResponseIncidentEvent[] = [
	{ kind: 'spectral', direction: dir(0.85, 0.2), wavelengthNm: 450, measure: 0.7, power: 0.7 },
	{ kind: 'spectral', direction: dir(0.25, 1.1), wavelengthNm: 630, measure: 1.2, power: 1.2 },
];
const maxDiff = (a: readonly number[], b: readonly number[]) =>
	Math.max(...a.map((value, index) => Math.abs(value - b[index]!)));

describe('G4 Stage 4a response span, descriptors and fail-closed validation', () => {
	it('freezes the six-query span matrix and satisfies only declared moment sets', () => {
		expect(Object.isFrozen(RESPONSE_SPAN_MATRIX)).toBe(true);
		expect(Object.isFrozen(RESPONSE_SPAN_MATRIX[0])).toBe(true);
		expect(Object.isFrozen(RESPONSE_SPAN_MATRIX[0]!.requiredMoments)).toBe(true);
		expect(RESPONSE_SPAN_MATRIX.map((row) => row.query)).toEqual([
			'incident-power',
			'incident-rgb',
			'spectral-lambert',
			'coupled-dielectric-diffuse',
			'charlie-sheen-layered',
			'dispersive-eye-suffix',
		]);
		expect(requiredMomentsForQuery('spectral-lambert')).toEqual([
			'spectral-incident-basis',
			'spectral-material-response',
			'incident-power',
		]);
		expect(requiredMomentsSatisfied('incident-rgb', new Set(['incident-rgb']))).toBe(false);
		expect(requiredMomentsSatisfied('incident-rgb', new Set(['incident-rgb', 'incident-power']))).toBe(true);
		expect(
			requiredMomentsSatisfied('dispersive-eye-suffix', new Set(['dispersive-wavelength-samples'])),
		).toBe(true);
		expect(requiredMomentsSatisfied('dispersive-eye-suffix', new Set(['replay']))).toBe(true);
		expect(requiredMomentsSatisfied('dispersive-eye-suffix', new Set(['incident-power']))).toBe(false);
		expect(responseSpanRow('dispersive-eye-suffix').approval).toBe('replay-required');
		expect(lambertSpanForSpectral({ kind: 'rgb' })).toBe('incident-rgb');
		expect(lambertSpanForSpectral({ kind: 'coupled-spectral' })).toBe('spectral-lambert');
		const lambert = descriptor({ id: 'lambert', family: 'lambert-uncoupled', shading: LAMBERT_SHADING });
		expect(termHasClass(lambert.terms, 'Q')).toBe(true);
		expect(termHasClass(lambert.terms, 'U')).toBe(false);
	});

	it('creates frozen descriptors and rejects malformed spans, families, terms and compression', () => {
		const lambert = descriptor({ id: 'lambert', family: 'lambert-uncoupled', shading: LAMBERT_SHADING });
		expect(Object.isFrozen(lambert)).toBe(true);
		expect(Object.isFrozen(lambert.terms)).toBe(true);
		expect(readResponseDescriptor({ ...lambert, requiredMoments: ['incident-rgb'] }).ok).toBe(false);
		expect(
			codeOf(() =>
				createResponseDescriptor({ ...lambert, requiredMoments: ['incident-rgb'] }),
			),
		).toBe('missing-span-moments');
		expect(codeOf(() => createResponseDescriptor({ ...lambert, requiredMoments: ['incident-rgb', 'incident-power', 'incident-power'] }))).toBe('duplicate-moment');
		expect(codeOf(() => descriptor({ id: 'bad-coupled', family: 'coupled-dielectric-diffuse', cls: 'Q', shading: COUPLED_SHADING }))).toBe('non-lambert-must-be-u');
		expect(codeOf(() => descriptor({ id: 'bad-material', family: 'coupled-dielectric-diffuse', shading: LAMBERT_SHADING }))).toBe('coupled-missing-dielectric');
		expect(codeOf(() => createResponseDescriptor({ ...lambert, compression: COMPRESSION }))).toBe('compression-without-basis');
		expect(codeOf(() => descriptor({
			id: 'bad-bins',
			family: 'charlie-sheen-layered',
			shading: CHARLIE_SHADING,
			angularBasis: { kind: 'directional-bins', frameGeneration: FRAME.frameGeneration, azimuthBins: 8, polarBins: 4, key: 'bins' },
		}))).toBe('missing-basis-moment');
		expect(codeOf(() => createResponseDescriptor({
			...lambert,
			angularBasis: { kind: 'directional-events', frameGeneration: 'other-frame', eventKey: 'events' },
		}))).toBe('basis-frame-mismatch');
		expect(codeOf(() => createResponseDescriptor({
			...lambert,
			query: 'spectral-lambert',
			requiredMoments: ['spectral-incident-basis', 'spectral-material-response', 'incident-power'],
		}))).toBe('query-spectral-mismatch');
		expect(codeOf(() => descriptor({
			id: 'coupled-bad-query',
			family: 'coupled-dielectric-diffuse',
			shading: COUPLED_SHADING,
			query: 'charlie-sheen-layered',
			requiredMoments: ['charlie-joint-events', 'spectral-material-response', 'incident-power'],
		}))).toBe('query-family-mismatch');
		expect(codeOf(() => descriptor({
			id: 'lambert-spectral-bad-query',
			family: 'lambert-uncoupled',
			spectral: SPECTRAL_MODEL,
			shading: LAMBERT_SHADING,
			query: 'incident-rgb',
		}))).toBe('query-spectral-mismatch');
		const baseline = descriptor({
			id: 'lambert-power',
			family: 'lambert-uncoupled',
			shading: LAMBERT_SHADING,
			query: 'incident-power',
			requiredMoments: ['incident-power'],
		});
		expect(baseline.query).toBe('incident-power');
		expect(codeOf(() => descriptor({ id: 'bad-lowrank', family: 'charlie-sheen-layered', shading: CHARLIE_SHADING, angularBasis: { kind: 'low-rank-joint', rank: 8, key: 'lr' } }))).toBe('missing-basis-moment');
		const coupled = descriptor({ id: 'coupled', family: 'coupled-dielectric-diffuse', shading: COUPLED_SHADING });
		const badTerm = { ...coupled, terms: coupled.terms.map((term) => ({ ...term, propagation: 'q-exchange' as const })) };
		expect(codeOf(() => createResponseDescriptor(badTerm))).toBe('u-term-in-exchange');
		const badSeparable = { ...coupled, terms: coupled.terms.map((term) => ({ ...term, separable: false })) };
		expect(codeOf(() => createResponseDescriptor(badSeparable))).toBe('term-separability-mismatch');
		expect(codeOf(() => createResponseDescriptor({
			...lambert,
			incidentEligible: false,
			incidentWithheldReason: 'test withheld',
		}))).toBe('incident-eligibility-mismatch');
		expect(codeOf(() => createResponseDescriptor({
			...lambert,
			terms: lambert.terms.map((term) => ({ ...term, incidentEligible: false })),
		}))).toBe('incident-eligibility-mismatch');
		const lambertU = createResponseDescriptor({
			...lambert,
			class: 'U',
			terms: termsFor('lambert-uncoupled', 'U'),
		});
		expect(responseDescriptorKey(lambertU)).not.toBe(responseDescriptorKey(lambert));
		const mismatchedExact = { ...lambert, shading: COUPLED_SHADING };
		expect(codeOf(() => evaluateExactKernelRgb(mismatchedExact, RGB_EVENTS[0]!.direction, VIEW))).toBe('lambert-has-specular-coupling');
	});

	it('evaluates exact events and separable moments equivalently, including relighting', () => {
		const lambert = descriptor({ id: 'lambert', family: 'lambert-uncoupled', shading: LAMBERT_SHADING });
		const coupled = descriptor({ id: 'coupled', family: 'coupled-dielectric-diffuse', shading: COUPLED_SHADING });
		const charlie = descriptor({ id: 'charlie', family: 'charlie-sheen-layered', shading: CHARLIE_SHADING });
		for (const [desc, events] of [
			[lambert, RGB_EVENTS],
			[coupled, RGB_EVENTS],
		] as const) {
			const exact = evaluateExactResponse(desc, events, VIEW).rgb;
			const moments = accumulateSeparableMoments(desc, events);
			const separable = evaluateSeparableResponse(desc, moments, VIEW).rgb;
			expect(maxDiff(exact, separable)).toBeLessThan(1e-12);
			expect(evaluateSeparableResponse(desc, moments, VIEW).incidentPower).toBe(1.5);
		}
		expect(supportsSeparableMoments(charlie)).toBe(false);
		expect(codeOf(() => accumulateSeparableMoments(charlie, RGB_EVENTS))).toBe('non-separable-response');
		expect(codeOf(() => evaluateSeparableResponse(coupled, accumulateSeparableMoments(lambert, RGB_EVENTS), VIEW))).toBe('moment-descriptor-mismatch');
		const dry = descriptor({
			id: 'coupled-dry',
			family: 'coupled-dielectric-diffuse',
			shading: { ...COUPLED_SHADING, clearcoat: 0 },
		});
		expect(codeOf(() => evaluateSeparableResponse(dry, accumulateSeparableMoments(coupled, RGB_EVENTS), VIEW))).toBe('moment-descriptor-mismatch');
		const kernel = resolveDiffuseKernel(coupled);
		expect(maxDiff(evaluateRgbKernel(kernel, RGB_EVENTS[0]!.direction, VIEW), evaluateExactKernelRgb(coupled, RGB_EVENTS[0]!.direction, VIEW))).toBeLessThan(1e-12);
		expect(evaluateExactKernelRgb(coupled, [1, 0, 0], VIEW)).toEqual([0, 0, 0]);

		const rgbLambertMoments = accumulateSeparableMoments(lambert, RGB_EVENTS);
		const relitRgb = relightRgbLambertMoments(rgbLambertMoments, [0.2, 0.4, 0.6]).rgb;
		expect(maxDiff(relitRgb, [0.12 / Math.PI, 0.32 / Math.PI, 0.66 / Math.PI])).toBeLessThan(1e-12);
		expect(codeOf(() => relightRgbLambertMoments(rgbLambertMoments, [-1, 0, 0]))).toBe('invalid-albedo');
	});

	it('matches spectral Lambert relighting and coupled spectral separable moments', () => {
		const lambertSpectral = descriptor({
			id: 'lambert-spectral',
			family: 'lambert-uncoupled',
			spectral: SPECTRAL_MODEL,
			shading: LAMBERT_SHADING,
			query: 'spectral-lambert',
			requiredMoments: ['spectral-incident-basis', 'spectral-material-response', 'incident-power'],
		});
		const moments = accumulateSeparableMoments(lambertSpectral, SPECTRAL_EVENTS);
		expect(maxDiff(evaluateSeparableResponse(lambertSpectral, moments, VIEW).rgb, evaluateExactResponse(lambertSpectral, SPECTRAL_EVENTS, VIEW).rgb)).toBeLessThan(1e-12);
		const newAlbedo = [0.25, 0.5, 0.75] as const;
		const relit = relightSpectralLambertMoments(moments, newAlbedo).rgb;
		const relitDescriptor = descriptor({
			id: 'lambert-relit',
			family: 'lambert-uncoupled',
			spectral: SPECTRAL_MODEL,
			shading: { ...LAMBERT_SHADING, rho: [newAlbedo[0], newAlbedo[1], newAlbedo[2]] },
			query: 'spectral-lambert',
			requiredMoments: ['spectral-incident-basis', 'spectral-material-response', 'incident-power'],
		});
		expect(maxDiff(relit, evaluateExactResponse(relitDescriptor, SPECTRAL_EVENTS, VIEW).rgb)).toBeLessThan(1e-12);
		expect(codeOf(() => relightSpectralLambertMoments(accumulateSeparableMoments(descriptor({ id: 'lambert-rgb2', family: 'lambert-uncoupled', shading: LAMBERT_SHADING }), RGB_EVENTS), newAlbedo))).toBe('relight-requires-spectral-lambert');

		const coupledSpectral = descriptor({
			id: 'coupled-spectral',
			family: 'coupled-dielectric-diffuse',
			spectral: SPECTRAL_MODEL,
			shading: COUPLED_SHADING,
		});
		const coupledMoments = accumulateSeparableMoments(coupledSpectral, SPECTRAL_EVENTS);
		expect(maxDiff(evaluateSeparableResponse(coupledSpectral, coupledMoments, VIEW).rgb, evaluateExactResponse(coupledSpectral, SPECTRAL_EVENTS, VIEW).rgb)).toBeLessThan(1e-12);
		expect(codeOf(() => evaluateExactResponse(lambertSpectral, RGB_EVENTS, VIEW))).toBe('rgb-event-for-spectral-descriptor');
		expect(codeOf(() => evaluateExactResponse(descriptor({ id: 'lambert-rgb3', family: 'lambert-uncoupled', shading: LAMBERT_SHADING }), SPECTRAL_EVENTS, VIEW))).toBe('spectral-event-for-rgb-descriptor');
		expect(codeOf(() => evaluateExactResponse(lambertSpectral, [{ kind: 'spectral', direction: dir(0.85, 0.2), wavelengthNm: 800, measure: 0.7, power: 0.7 }], VIEW))).toBe('wavelength-out-of-range');
		expect(codeOf(() => evaluateExactResponse(lambertSpectral, SPECTRAL_EVENTS, [0, 0, -1]))).toBe('below-horizon-direction');
		expect(codeOf(() => evaluateExactResponse(lambertSpectral, SPECTRAL_EVENTS, [2, 0, 0]))).toBe('non-unit-direction');
	});
});

describe('G4 Stage 4a bounded angular representations and error bounds', () => {
	const lowrankLambert = descriptor({
		id: 'lambert-lowrank',
		family: 'lambert-uncoupled',
		shading: LAMBERT_SHADING,
		requiredMoments: ['incident-rgb', 'incident-power', 'directional-samples'],
		angularBasis: { kind: 'low-rank-joint', rank: 1, key: 'lr1' },
		compression: COMPRESSION,
	});
	const binsCoupled = descriptor({
		id: 'coupled-bins',
		family: 'coupled-dielectric-diffuse',
		shading: COUPLED_SHADING,
		requiredMoments: ['coupled-dielectric-incident-factor', 'spectral-material-response', 'incident-power', 'angular-bins'],
		angularBasis: { kind: 'directional-bins', frameGeneration: FRAME.frameGeneration, azimuthBins: 8, polarBins: 4, key: 'bins' },
		compression: COMPRESSION,
	});
	const lowrankCharlie = descriptor({
		id: 'charlie-lowrank',
		family: 'charlie-sheen-layered',
		shading: CHARLIE_SHADING,
		requiredMoments: ['charlie-joint-events', 'spectral-material-response', 'incident-power', 'directional-samples'],
		angularBasis: { kind: 'low-rank-joint', rank: 8, key: 'lr8' },
		compression: COMPRESSION,
	});

	it('is exact for separable rank-1 low rank and bounds bins and joint low-rank error', () => {
		expect(LOW_RANK_MODE_TOLERANCE).toBe(1e-3);
		const views = [VIEW, dir(0.2, 2.2), dir(0.8, 4.1)];
		const rank1 = createLowRankRepresentation(lowrankLambert, RGB_EVENTS, { rank: 1 });
		expect(Object.isFrozen(rank1)).toBe(true);
		expect(Object.isFrozen(rank1.seeds)).toBe(true);
		expect(Object.isFrozen(rank1.moments[0])).toBe(true);
		expect(Object.isFrozen(rank1.moments[0]![0])).toBe(true);
		const suppliedSeeds: [number, number, number][] = [[0, 0, 1]];
		const customSeeds = createLowRankRepresentation(lowrankLambert, RGB_EVENTS, {
			rank: 1,
			seeds: suppliedSeeds,
		});
		expect(customSeeds.seeds).not.toBe(suppliedSeeds);
		suppliedSeeds[0]![0] = 0.7;
		suppliedSeeds.push([1, 0, 0]);
		expect(customSeeds.seeds).toHaveLength(1);
		expect(customSeeds.seeds[0]![0]).toBe(0);
		expect(Object.isFrozen(accumulateSeparableMoments(lowrankLambert, RGB_EVENTS))).toBe(true);
		expect(representationKernelCallsPerQuery(rank1)).toBe(1);
		expect(estimateRepresentationBytes(rank1).totalBytes).toBeLessThan(estimateRepresentationBytes(createDirectionalBinRepresentation(binsCoupled, RGB_EVENTS, { azimuthBins: 8, polarBins: 4 })).totalBytes);
		for (const view of views) {
			expect(maxDiff(evaluateBoundedRepresentation(lowrankLambert, rank1, view).rgb, evaluateExactResponse(lowrankLambert, RGB_EVENTS, view).rgb)).toBeLessThan(1e-12);
		}
		expect(maxDiff(evaluateApproximateKernelRgb(lowrankLambert, rank1, RGB_EVENTS[0]!.direction, VIEW), evaluateExactKernelRgb(lowrankLambert, RGB_EVENTS[0]!.direction, VIEW))).toBeLessThan(1e-12);

		const bins = createDirectionalBinRepresentation(binsCoupled, RGB_EVENTS, { azimuthBins: 8, polarBins: 4 });
		expect(Object.isFrozen(bins)).toBe(true);
		expect(Object.isFrozen(bins.moments[0]![0])).toBe(true);
		expect(representationKernelCallsPerQuery(bins)).toBe(32);
		expect(binCenterDirection({ azimuthBins: 8, polarBins: 4 }, directionToBin(dir(0.5, 0.5), { azimuthBins: 8, polarBins: 4 }).binIndex)[2]).toBeCloseTo(0.625, 12);
		const metrics = computeCompressionMetrics(binsCoupled, bins, RGB_EVENTS, views);
		expect(metrics.boundHolds).toBe(true);
		expect(metrics.maxAbsoluteError).toBeGreaterThan(0);
		expect(metrics.maxAbsoluteError).toBeLessThanOrEqual(metrics.maxAbsoluteErrorBound);
		expect(metrics.views.every((entry) => entry.boundHolds)).toBe(true);

		const charlieRep = createLowRankRepresentation(lowrankCharlie, RGB_EVENTS, { rank: 8 });
		const charlieMetrics = computeCompressionMetrics(lowrankCharlie, charlieRep, RGB_EVENTS, views);
		expect(charlieMetrics.boundHolds).toBe(true);
		expect(charlieMetrics.maxAbsoluteError).toBeLessThanOrEqual(charlieMetrics.maxAbsoluteErrorBound + 1e-12);
	});

	it('validates directions, basis contracts, descriptors and spectral error bounds', () => {
		const seed = hemisphereSeeds(1)[0]!;
		expect(seed[0]).toBeCloseTo(Math.sqrt(3) / 2, 12);
		expect(seed[1]).toBeCloseTo(0, 12);
		expect(seed[2]).toBeCloseTo(0.5, 12);
		expect(hemisphereSeeds(4).every((seed) => Math.abs(Math.hypot(...seed) - 1) < 1e-12)).toBe(true);
		expect(codeOf(() => createDirectionalBinRepresentation(lowrankLambert, RGB_EVENTS, { azimuthBins: 8, polarBins: 4 }))).toBe('descriptor-no-bounded-basis');
		expect(codeOf(() => createDirectionalBinRepresentation(binsCoupled, RGB_EVENTS, { azimuthBins: 16, polarBins: 8 }))).toBe('representation-basis-mismatch');
		expect(codeOf(() => createDirectionalBinRepresentation(binsCoupled, RGB_EVENTS, { azimuthBins: 0, polarBins: 4 }))).toBe('invalid-azimuth-bins');
		expect(codeOf(() => createLowRankRepresentation(lowrankLambert, RGB_EVENTS, { rank: 2 }))).toBe('representation-basis-mismatch');
		for (const rank of [0, -1, Number.POSITIVE_INFINITY]) {
			expect(codeOf(() => createLowRankRepresentation(lowrankLambert, RGB_EVENTS, { rank }))).toBe('invalid-rank');
		}
		expect(codeOf(() => createLowRankRepresentation(lowrankLambert, RGB_EVENTS, { rank: 1, seeds: [[0, 0, 1], [1, 0, 0]] }))).toBe('seed-count-mismatch');
		expect(codeOf(() => createLowRankRepresentation(lowrankLambert, RGB_EVENTS, { rank: 1, seeds: [[1, 0, 0]] }))).toBe('below-horizon-direction');
		const rank1 = createLowRankRepresentation(lowrankLambert, RGB_EVENTS, { rank: 1 });
		expect(codeOf(() => evaluateBoundedRepresentation(binsCoupled, rank1, VIEW))).toBe('representation-descriptor-mismatch');
		expect(codeOf(() => evaluateApproximateKernelRgb(lowrankLambert, rank1, [0, 0, -1], VIEW))).toBe('below-horizon-direction');
		expect(codeOf(() => evaluateApproximateKernelRgb(lowrankLambert, rank1, [2, 0, 0], VIEW))).toBe('non-unit-direction');
		expect(codeOf(() => evaluateApproximateKernelRgb(binsCoupled, rank1, RGB_EVENTS[0]!.direction, VIEW))).toBe('representation-descriptor-mismatch');
		const bins = createDirectionalBinRepresentation(binsCoupled, RGB_EVENTS, { azimuthBins: 8, polarBins: 4 });
		expect(codeOf(() => computeCompressionMetrics(binsCoupled, bins, RGB_EVENTS, []))).toBe('empty-views');
		expect(codeOf(() => evaluateBoundedRepresentation(binsCoupled, bins, [0, 0, -1]))).toBe('below-horizon-direction');

		const spectralCharlie = descriptor({
			id: 'charlie-spectral-lowrank',
			family: 'charlie-sheen-layered',
			spectral: SPECTRAL_MODEL,
			shading: CHARLIE_SHADING,
			requiredMoments: ['charlie-joint-events', 'spectral-material-response', 'incident-power', 'directional-samples'],
			angularBasis: { kind: 'low-rank-joint', rank: 8, key: 'lr8' },
			compression: COMPRESSION,
		});
		const spectralRep = createLowRankRepresentation(spectralCharlie, SPECTRAL_EVENTS, { rank: 8 });
		const spectralMetrics = computeCompressionMetrics(spectralCharlie, spectralRep, SPECTRAL_EVENTS, [VIEW, dir(0.2, 2.2)]);
		expect(spectralMetrics.boundHolds).toBe(true);
		expect(spectralMetrics.maxAbsoluteError).toBeLessThanOrEqual(spectralMetrics.maxAbsoluteErrorBound + 1e-12);
		expect(codeOf(() => evaluateApproximateKernelSpectral(spectralCharlie, spectralRep, dir(0.85, 0.2), VIEW, 800))).toBe('wavelength-out-of-range');
		const approxKernel = evaluateApproximateKernelSpectral(spectralCharlie, spectralRep, dir(0.85, 0.2), VIEW, 450);
		expect(approxKernel.every((value) => Number.isFinite(value))).toBe(true);

		const spectralLambertLowrank = descriptor({
			id: 'lambert-spectral-lowrank',
			family: 'lambert-uncoupled',
			spectral: SPECTRAL_MODEL,
			shading: LAMBERT_SHADING,
			query: 'spectral-lambert',
			requiredMoments: ['spectral-incident-basis', 'spectral-material-response', 'incident-power', 'directional-samples'],
			angularBasis: { kind: 'low-rank-joint', rank: 1, key: 'lr1' },
			compression: COMPRESSION,
		});
		const lambertRep = createLowRankRepresentation(spectralLambertLowrank, SPECTRAL_EVENTS, { rank: 1 });
		const lambertApprox = evaluateApproximateKernelSpectral(
			spectralLambertLowrank,
			lambertRep,
			SPECTRAL_EVENTS[0]!.direction,
			VIEW,
			450,
		);
		const lambertExact = evaluateExactResponse(
			spectralLambertLowrank,
			[{ kind: 'spectral', direction: SPECTRAL_EVENTS[0]!.direction, wavelengthNm: 450, measure: 1, power: 1 }],
			VIEW,
		).rgb;
		expect(maxDiff(lambertApprox, lambertExact)).toBeLessThan(1e-12);
	});
});
